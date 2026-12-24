/**
 * Cross-references between compose keys: the service names under `depends_on`,
 * the network names under a service's `networks`, the volume names in mount
 * sources, and the config/secret names a service grants access to. Pure logic
 * over the parsed YAML AST (offsets only, no vscode dependency); the
 * definition provider turns a reference under the cursor into a Location and
 * the diagnostic provider reports references that resolve to nothing.
 *
 * Reference shapes (verified against the bundled compose-spec.json schema):
 * - depends_on / networks: a list of names or a map whose KEYS are the names;
 * - configs / secrets: a list of names or of long-syntax objects with a
 *   `source` name;
 * - volumes: a list of short-syntax `VOLUME:CONTAINER_PATH[:MODE]` strings or
 *   long-syntax objects with a `type` and a `source` name.
 */
import * as YAML from "yaml";
import { isAlias, isMap, isScalar, isSeq } from "yaml";
import type { ParsedNode } from "yaml";

import { getNode } from "@src/lib/yaml/yamlAst";
import { collectAnchors } from "@src/lib/yaml/yamlAnchors";
import { keyValue, pathAtOffset } from "@src/lib/yaml/yamlPath";

/** The kinds of cross-references a service can hold. */
export type RefKind = "service" | "network" | "volume" | "config" | "secret";

/** The top-level section each reference kind resolves against. */
export const REF_SECTIONS: Record<RefKind, string> = {
  service: "services",
  network: "networks",
  volume: "volumes",
  config: "configs",
  secret: "secrets",
};

/** The service keys carrying references, and what they reference. */
const REF_KEYS: Record<string, RefKind> = {
  depends_on: "service",
  networks: "network",
  volumes: "volume",
  configs: "config",
  secrets: "secret",
};

/** Volume types whose `source` is NOT a named volume of the compose file. */
const NON_VOLUME_TYPES = new Set([
  "bind",
  "tmpfs",
  "npipe",
  "cluster",
  "image",
]);

/** Charset of compose volume/network/service names (compose-spec pattern). */
const NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/** Windows drive paths (`C:\data:...`) are binds, never named volumes. */
const WINDOWS_PATH = /^[A-Za-z]:/;

/** A reference found in a compose document. */
export interface ComposeRef {
  kind: RefKind;
  name: string;
  /** The scalar node holding the reference (its range covers the name). */
  node: ParsedNode;
}

/**
 * Whether a name is a valid compose service/network/volume/config/secret
 * name (the compose-spec charset). Used to validate rename targets: a new
 * name with whitespace, `:` or template markers would corrupt the file.
 * @param name The candidate name.
 * @returns True when the name is acceptable.
 */
export function isValidRefName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

/**
 * Whether docker compose requires the reference to exist in the file. Named
 * volumes are created on the fly, so an unknown volume is legitimate; every
 * other kind fails the project at load time when unresolved.
 * @param kind The reference kind.
 * @returns True when an unknown name is a user error.
 */
export function refMustExist(kind: RefKind): boolean {
  return kind !== "volume";
}

/**
 * The named volume referenced by a short-syntax mount string, or null when
 * the string is a bind mount (`./site:/x`, `/abs:/x`, `C:\data:/x`), an
 * anonymous mount, or contains a variable/placeholder.
 * @param mount The raw short-syntax string.
 * @returns The volume name, or null.
 */
function shortSyntaxVolumeName(mount: string): string | null {
  if (!mount || mount.includes("$") || WINDOWS_PATH.test(mount)) {
    return null;
  }
  const colon = mount.indexOf(":");
  if (colon <= 0) {
    return null;
  }
  const source = mount.slice(0, colon);
  return NAME_PATTERN.test(source) ? source : null;
}

/**
 * The reference held by a scalar: the name itself, or — for volumes — the
 * named volume parsed out of the short syntax.
 * @param kind The reference kind.
 * @param node The scalar node holding the name.
 * @returns The reference, or null.
 */
function scalarRef(kind: RefKind, node: ParsedNode): ComposeRef | null {
  if (!isScalar(node) || typeof node.value !== "string" || !node.value) {
    return null;
  }
  const name =
    kind === "volume" ? shortSyntaxVolumeName(node.value) : node.value;
  return name ? { kind, name, node } : null;
}

/**
 * The reference held by a long-syntax list item (`source: <name>`), or null
 * when the item has no usable source (or, for volumes, when its type is not
 * a named volume).
 * @param kind The reference kind.
 * @param item The long-syntax mapping node.
 * @returns The reference, or null.
 */
function longSyntaxRef(kind: RefKind, item: ParsedNode): ComposeRef | null {
  if (!isMap(item)) {
    return null;
  }
  if (kind === "volume") {
    const typePair = item.items.find((pair) => keyValue(pair.key) === "type");
    const type =
      typePair &&
      isScalar(typePair.value) &&
      typeof typePair.value.value === "string"
        ? typePair.value.value
        : "volume";
    if (NON_VOLUME_TYPES.has(type)) {
      return null;
    }
  }
  const sourcePair = item.items.find((pair) => keyValue(pair.key) === "source");
  if (!sourcePair || !isScalar(sourcePair.value)) {
    return null;
  }
  const value = sourcePair.value.value;
  if (typeof value !== "string" || !value) {
    return null;
  }
  // The long-syntax source is the bare name (the target path is separate);
  // templated names cannot be resolved statically.
  if (kind === "volume" && value.includes("$")) {
    return null;
  }
  return { kind, name: value, node: sourcePair.value };
}

function refsFromMapping(
  node: ParsedNode,
  yamlDoc: YAML.Document.Parsed,
  depth = 0,
): ComposeRef[] {
  if (!isMap(node)) {
    return [];
  }
  const out: ComposeRef[] = [];
  for (const pair of node.items) {
    if (isMergeKey(pair.key)) {
      // `<<: *anchor` (merge: true resolves the values for getIn/toJS, but the
      // pairs stay out of .items): the anchor's ref-bearing keys apply to this
      // mapping too, and their source text lives in the anchor block.
      out.push(...refsFromMergeValue(yamlDoc, pair.value, depth));
      continue;
    }
    const key = keyValue(pair.key);
    const pairKind = key !== null ? REF_KEYS[key] : undefined;
    if (pairKind && pair.value) {
      out.push(...refsFromCollection(pairKind, pair.value));
    }
  }
  return out;
}

/** True for the YAML merge key `<<` (its scalar value is null; the source is). */
function isMergeKey(key: ParsedNode | null | undefined): boolean {
  return isScalar(key) && key.source === "<<";
}

/**
 * Merge values: one alias, one mapping, or a sequence of aliases/mappings
 * (`<<: [*a, *b]`). Aliases survive merge:true parsing (the AST keeps the
 * `*name` node), so they are resolved back to their anchored node — the refs
 * found there carry the anchor block's source text as their range.
 */
function refsFromMergeValue(
  yamlDoc: YAML.Document.Parsed,
  value: ParsedNode | null,
  depth = 0,
): ComposeRef[] {
  if (depth > 10) {
    return [];
  }
  if (isAlias(value)) {
    const target = collectAnchors(yamlDoc).get(value.source);
    return target ? refsFromMapping(target, yamlDoc, depth + 1) : [];
  }
  if (isMap(value)) {
    return refsFromMapping(value, yamlDoc, depth + 1);
  }
  if (isSeq(value)) {
    return value.items.flatMap((item) =>
      refsFromMergeValue(yamlDoc, item, depth + 1),
    );
  }
  return [];
}

/**
 * Every reference held by one service-level collection (the value of
 * `depends_on`, `networks`, `volumes`, `configs` or `secrets`).
 * @param kind The reference kind of the collection.
 * @param node The collection node (sequence or, for depends_on/networks, map).
 * @returns The references found.
 */
function refsFromCollection(kind: RefKind, node: ParsedNode): ComposeRef[] {
  if (isSeq(node)) {
    const out: ComposeRef[] = [];
    for (const item of node.items) {
      // Long syntax (configs/secrets/volumes) or a plain name string.
      const ref = isMap(item)
        ? longSyntaxRef(kind, item)
        : scalarRef(kind, item);
      if (ref) {
        out.push(ref);
      }
    }
    return out;
  }
  if (isMap(node) && (kind === "service" || kind === "network")) {
    // Map form of depends_on / networks: the KEYS are the referenced names.
    const out: ComposeRef[] = [];
    for (const pair of node.items) {
      if (!pair.key) {
        continue;
      }
      const name = keyValue(pair.key);
      if (name) {
        out.push({ kind, name, node: pair.key });
      }
    }
    return out;
  }
  return [];
}

/**
 * Collect every cross-reference in the document: for each service, the
 * references of its depends_on/networks/volumes/configs/secrets.
 * @param yamlDoc The parsed YAML document.
 * @returns The references in document order (may be empty).
 */
export function collectComposeRefs(
  yamlDoc: YAML.Document.Parsed,
): ComposeRef[] {
  const root = yamlDoc.contents;
  if (!isMap(root)) {
    return [];
  }
  const services = root.items.find((pair) => keyValue(pair.key) === "services");
  if (!services || !isMap(services.value)) {
    return [];
  }
  const out: ComposeRef[] = [];
  for (const servicePair of services.value.items) {
    if (!isMap(servicePair.value)) {
      continue;
    }
    out.push(...refsFromMapping(servicePair.value, yamlDoc));
  }
  return out;
}

/**
 * Whether the reference resolves to a definition in this document. The
 * implicit `default` network always exists (compose creates it when absent);
 * every other name must appear as a key of its top-level section.
 * @param yamlDoc The parsed YAML document.
 * @param ref The reference to resolve.
 * @returns True when the name is defined (or implicitly available).
 */
export function refTargetExists(
  yamlDoc: YAML.Document.Parsed,
  ref: ComposeRef,
): boolean {
  if (ref.kind === "network" && ref.name === "default") {
    return true;
  }
  const section = getNode(yamlDoc, [REF_SECTIONS[ref.kind]]);
  if (!isMap(section)) {
    return false;
  }
  return section.items.some((pair) => keyValue(pair.key) === ref.name);
}

/**
 * The definition of a name in its top-level section: the `db:` key under
 * `services:` for a service, and so on. The renameable counterpart of the
 * references refAtOffset() finds.
 * @param yamlDoc The parsed YAML document.
 * @param kind The reference kind.
 * @param name The defined name.
 * @returns The definition (its node is the key scalar), or null when the
 *   section or the name is absent.
 */
export function definitionOfName(
  yamlDoc: YAML.Document.Parsed,
  kind: RefKind,
  name: string,
): ComposeRef | null {
  const root = yamlDoc.contents;
  if (!isMap(root)) {
    return null;
  }
  const sectionPair = root.items.find(
    (pair) => keyValue(pair.key) === REF_SECTIONS[kind],
  );
  if (!sectionPair || !isMap(sectionPair.value)) {
    return null;
  }
  const keyPair = sectionPair.value.items.find(
    (pair) => keyValue(pair.key) === name,
  );
  if (!keyPair?.key) {
    return null;
  }
  return { kind, name, node: keyPair.key };
}

/**
 * The definition under a cursor offset: a key of one of the top-level
 * reference sections (`services`, `networks`, `volumes`, `configs`,
 * `secrets`), i.e. the renameable counterpart of refAtOffset().
 * @param yamlDoc The parsed YAML document.
 * @param offset The cursor offset.
 * @returns The definition (its node is the key scalar), or null.
 */
export function definitionAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
): ComposeRef | null {
  const path = pathAtOffset(yamlDoc, offset);
  if (!path || path.length !== 2) {
    return null;
  }
  const [section, name] = path;
  if (typeof section !== "string" || typeof name !== "string") {
    return null;
  }
  const kind = (Object.keys(REF_SECTIONS) as RefKind[]).find(
    (candidate) => REF_SECTIONS[candidate] === section,
  );
  if (!kind) {
    return null;
  }
  return definitionOfName(yamlDoc, kind, name);
}

/**
 * The exact offsets of a reference/definition NAME inside its node: the
 * scalar's value without quotes, and — for short-syntax volume mounts —
 * only the volume-name prefix before the first `:`.
 *
 * Empirical `yaml` facts the offsets rely on (pinned by tests): for scalars,
 * `range[1]` is the value end (only later range entries may cover the
 * trailing line break), and the range of a quoted scalar includes the quote
 * characters.
 * @param text The document text the node ranges index into.
 * @param ref The reference or definition (kind + name + node).
 * @returns Half-open [start, end) offsets of the name, or null.
 */
export function refNameOffsets(
  text: string,
  ref: ComposeRef,
): [number, number] | null {
  const range = ref.node.range;
  if (!Array.isArray(range) || range.length < 2) {
    return null;
  }
  let start = range[0];
  let end = range[1];
  let raw = text.slice(start, end);
  // Defensive: some node shapes include trailing whitespace in range[1].
  const trailing = raw.length - raw.trimEnd().length;
  if (trailing > 0) {
    end -= trailing;
    raw = raw.slice(0, raw.length - trailing);
  }
  if (
    raw.length > 1 &&
    (raw[0] === '"' || raw[0] === "'") &&
    raw.endsWith(raw[0])
  ) {
    start += 1;
    end -= 1;
    raw = raw.slice(1, -1);
  }
  if (ref.kind === "volume") {
    // Definitions under `volumes:` are plain names; short-syntax mount
    // references name only the prefix before the first `:`.
    if (!raw.startsWith(ref.name)) {
      return null;
    }
    return [start, start + ref.name.length];
  }
  if (raw !== ref.name) {
    return null;
  }
  return [start, end];
}

/**
 * The reference under a cursor offset, or null when the offset is not on a
 * reference: a depends_on/networks list entry or map key, a configs/secrets
 * name or long-syntax `source`, or a named-volume mount source.
 * @param yamlDoc The parsed YAML document.
 * @param offset The cursor offset.
 * @returns The reference, or null.
 */
export function refAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
): ComposeRef | null {
  const path = pathAtOffset(yamlDoc, offset);
  if (!path || path.length < 3) {
    return null;
  }
  if (path[0] !== "services" || typeof path[1] !== "string") {
    return null;
  }
  const kind = typeof path[2] === "string" ? REF_KEYS[path[2]] : undefined;
  if (!kind) {
    return null;
  }
  const collection = getNode(yamlDoc, path.slice(0, 3));
  if (!collection) {
    return null;
  }
  const rest = path.slice(3);
  if (isSeq(collection)) {
    if (rest.length === 0 || typeof rest[0] !== "number") {
      return null;
    }
    const item = collection.items[rest[0]];
    if (!item) {
      return null;
    }
    // Cursor on the item itself (short syntax or long-syntax braces).
    if (rest.length === 1) {
      return isMap(item) ? longSyntaxRef(kind, item) : scalarRef(kind, item);
    }
    // Inside a long-syntax item: only the `source` value resolves.
    if (rest.length === 2 && rest[1] === "source") {
      return longSyntaxRef(kind, item);
    }
    return null;
  }
  if (isMap(collection)) {
    // Map form (depends_on / networks): any position inside a pair — its key,
    // its options — resolves to that pair's key reference.
    const name = rest[0];
    if (typeof name !== "string") {
      return null;
    }
    const pair = collection.items.find(
      (candidate) => keyValue(candidate.key) === name,
    );
    if (!pair || !pair.key) {
      return null;
    }
    return { kind, name, node: pair.key };
  }
  return null;
}

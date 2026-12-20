/**
 * YAML anchors and aliases: locate `&name` definitions and `*name` uses in a
 * parsed document. Pure logic (offsets only, no vscode dependency); the
 * definition and references providers in @src/features/definition convert the
 * offsets to Locations.
 *
 * AST facts this relies on (verified against the `yaml` package):
 * - an anchor is a property of the anchored node (node.anchor), and the
 *   `&name` token itself is OUTSIDE the node's range, so anchorTokenStart()
 *   locates it in the raw text;
 * - an alias node (isAlias) covers its whole `*name` token in its range and
 *   carries the anchor name in `.source`;
 * - aliases survive `merge: true` parsing, including under a merge key
 *   (`<<: *base` keeps its alias value; the `<<` key is a scalar whose
 *   source is "<<").
 */
import * as YAML from "yaml";
import { isAlias, isMap, isScalar, isSeq } from "yaml";
import type { ParsedNode } from "yaml";

/** A `*name` alias use found in the document. */
export interface AliasUse {
  /** The anchor name the alias points to (without the `*`). */
  name: string;
  /** Start offset of the `*name` token. */
  start: number;
  /** End offset of the `*name` token. */
  end: number;
  /** True when the alias is a merge key value (`<<: *name`). */
  isMerge: boolean;
}

/** An anchor definition: its name and the node it is attached to. */
export interface AnchorDefinition {
  name: string;
  node: ParsedNode;
}

/**
 * Recursively visit every node of the parsed document, in document order.
 * Map pairs visit the key first, then the value (like the source order).
 * @param node The node to visit.
 * @param visit Callback invoked for every node.
 * @param isMergeFor value nodes of a merge key (`<<: *name`), true.
 */
function visitNode(
  node: unknown,
  visit: (node: ParsedNode, isMerge: boolean) => void,
  isMerge = false,
): void {
  if (!node || typeof node !== "object") {
    return;
  }
  const parsed = node as ParsedNode;
  visit(parsed, isMerge);
  if (isMap(parsed)) {
    for (const pair of parsed.items) {
      visitNode(pair.key, visit);
      // `<<: *name`: the value alias is flagged so the providers can treat
      // merge uses like any other alias use (the merge key is a scalar
      // whose source is "<<" — its value is the MERGE_KEY symbol).
      visitNode(
        pair.value,
        visit,
        isScalar(pair.key) && pair.key.source === "<<",
      );
    }
  } else if (isSeq(parsed)) {
    for (const item of parsed.items) {
      visitNode(item, visit);
    }
  }
}

/**
 * Collect the anchor definitions of a document: anchor name -> first node
 * carrying it (`&name`). Duplicate anchors are invalid YAML; the first wins.
 * @param yamlDoc The parsed YAML document.
 * @returns The anchors keyed by name.
 */
export function collectAnchors(
  yamlDoc: YAML.Document.Parsed,
): Map<string, ParsedNode> {
  const anchors = new Map<string, ParsedNode>();
  visitNode(yamlDoc.contents, (node) => {
    if (typeof node.anchor === "string" && node.anchor) {
      if (!anchors.has(node.anchor)) {
        anchors.set(node.anchor, node);
      }
    }
  });
  return anchors;
}

/**
 * Collect every `*name` alias use of a document, in document order.
 * @param yamlDoc The parsed YAML document.
 * @returns The alias uses.
 */
export function collectAliasUses(yamlDoc: YAML.Document.Parsed): AliasUse[] {
  const uses: AliasUse[] = [];
  visitNode(yamlDoc.contents, (node, isMerge) => {
    if (isAlias(node) && Array.isArray(node.range) && node.range.length >= 2) {
      // range = [start, contentEnd, nodeEnd]; the token ends at contentEnd
      // (nodeEnd includes the trailing newline).
      uses.push({
        name: node.source,
        start: node.range[0],
        end: node.range[1],
        isMerge,
      });
    }
  });
  return uses;
}

/**
 * The alias use whose `*name` token contains the offset, or null.
 * @param yamlDoc The parsed YAML document.
 * @param offset The cursor offset.
 * @returns The alias use, or null.
 */
export function aliasAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
): AliasUse | null {
  return (
    collectAliasUses(yamlDoc).find(
      (use) => offset >= use.start && offset <= use.end,
    ) ?? null
  );
}

/**
 * Offset of the `&name` token introducing an anchored node. The token sits
 * before the node's range (the `yaml` package does not include it), so it is
 * located in the raw text: the last `&name` occurrence at or before the node
 * start whose next character is not a name character (so `&base` does not
 * match `&base2`).
 * @param text The raw document text.
 * @param name The anchor name (without the `&`).
 * @param nodeStart Start offset of the anchored node.
 * @returns The token offset, or null when not found.
 */
export function anchorTokenStart(
  text: string,
  name: string,
  nodeStart: number,
): number | null {
  const token = `&${name}`;
  let index = -1;
  let best: number | null = null;
  while ((index = text.indexOf(token, index + 1)) !== -1) {
    if (index > nodeStart) {
      break;
    }
    const after = text[index + token.length];
    if (after === undefined || !/[\w-]/.test(after)) {
      best = index;
    }
  }
  return best;
}

/**
 * The anchor definition under the cursor: either the cursor sits on the
 * `&name` token itself or anywhere inside the anchored node's range.
 * @param yamlDoc The parsed YAML document.
 * @param offset The cursor offset.
 * @param text The raw document text (for the `&name` token lookup).
 * @returns The anchor definition, or null.
 */
export function anchorAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
  text: string,
): AnchorDefinition | null {
  for (const [name, node] of collectAnchors(yamlDoc)) {
    if (!Array.isArray(node.range)) {
      continue;
    }
    const nodeEnd = node.range[node.range.length - 1];
    const tokenStart = anchorTokenStart(text, name, node.range[0]);
    const onToken =
      tokenStart !== null &&
      offset >= tokenStart &&
      offset <= tokenStart + name.length;
    const onNode = offset >= node.range[0] && offset <= nodeEnd;
    if (onToken || onNode) {
      return { name, node };
    }
  }
  return null;
}

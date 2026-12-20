/**
 * YAML AST path walking: find the key path under a cursor offset in a
 * document parsed by the `yaml` package. Pure logic, no vscode dependency.
 */
import * as YAML from "yaml";
import { isAlias, isScalar, YAMLMap, YAMLSeq } from "yaml";
import type { ParsedNode } from "yaml";

/** Path segments identifying a node: map keys as strings, sequence items as indices. */
export type PathSegments = Array<string | number>;

/**
 * True when the node's [start, end] source range contains the offset.
 * @param node The node to check.
 * @param offset The offset to check.
 * @returns True if the offset is within the node's range.
 */
function inRange(node: ParsedNode | null | undefined, offset: number): boolean {
  return (
    Array.isArray(node?.range) &&
    offset >= node.range[0] &&
    offset <= node.range[node.range.length - 1]
  );
}

/**
 * String value of a YAML key node (falls back to its raw source).
 * @param key The YAML key node.
 * @returns The string value or null.
 */
export function keyValue(key: ParsedNode | null | undefined): string | null {
  if (!key) {
    return null;
  } else {
    if (isScalar(key)) {
      return key.value !== null && key.value !== undefined
        ? String(key.value)
        : key.source;
    } else if (isAlias(key)) {
      return key.source;
    } else {
      return null;
    }
  }
}

/**
 * Walk the YAML AST from the root down to the node containing `offset` and
 * return its path as an array of segments: map keys as strings, sequence
 * items as numeric indices (e.g. ['services', 'web', 'ports', 0]). Hovering
 * a key returns the path INCLUDING that key, so `image` under services.web
 * resolves to services.web.image.
 * @param yamlDoc The parsed YAML document.
 * @param offset The offset to find the path for.
 * @returns The path segments or null if the offset is outside the document.
 */
export function pathAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
): PathSegments | null {
  const path: PathSegments = [];
  let node: ParsedNode | null | undefined = yamlDoc.contents;
  if (!node || !inRange(node, offset)) {
    return null;
  }
  let guard = 0;
  while (node && guard++ < 200) {
    if (node instanceof YAMLMap) {
      let descended = false;
      for (const pair of node.items) {
        // Offset sits on the key itself: the key is the last path segment.
        if (pair.key && inRange(pair.key, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          return path;
        }
        if (pair.value && inRange(pair.value, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          node = pair.value;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else if (node instanceof YAMLSeq) {
      let descended = false;
      for (let i = 0; i < node.items.length; i++) {
        const item: ParsedNode | undefined = node.items[i];
        if (item && inRange(item, offset)) {
          path.push(i);
          node = item;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else {
      // Scalar: nothing left to descend into.
      return path;
    }
  }
  return path;
}

/**
 * The deepest AST node at (or next to) a cursor offset, mirroring the
 * pathAtOffset() walk. Unlike pathAtOffset(), it also handles offsets in the
 * gap between a key and its value — where a YAML tag token (`!override`,
 * `!reset`) lives: those sit AFTER the key's range and BEFORE the value's
 * content range, so neither contains them (the `yaml` package excludes tag
 * tokens from node ranges). Such offsets resolve to the pair's value node,
 * whose `.tag` the hover provider documents.
 * @param yamlDoc The parsed YAML document.
 * @param offset The offset to find the node for.
 * @returns The node at the offset, or null when the offset is outside the document.
 */
export function nodeAtOffset(
  yamlDoc: YAML.Document.Parsed,
  offset: number,
): ParsedNode | null {
  let node: ParsedNode | null | undefined = yamlDoc.contents;
  if (!node || !inRange(node, offset)) {
    return null;
  }
  let guard = 0;
  while (node && guard++ < 200) {
    if (node instanceof YAMLMap) {
      let descended = false;
      for (const pair of node.items) {
        if (pair.key && inRange(pair.key, offset)) {
          return pair.key;
        }
        if (pair.value && inRange(pair.value, offset)) {
          node = pair.value;
          descended = true;
          break;
        }
        // Key-to-value gap (tag token or the whitespace after `key:`):
        // report the value node so its tag is reachable.
        if (
          pair.key &&
          pair.value &&
          Array.isArray(pair.key.range) &&
          Array.isArray(pair.value.range) &&
          offset > pair.key.range[1] &&
          offset <= pair.value.range[pair.value.range.length - 1]
        ) {
          return pair.value;
        }
      }
      if (!descended) {
        return node;
      }
    } else if (node instanceof YAMLSeq) {
      let descended = false;
      for (const item of node.items) {
        if (item && inRange(item, offset)) {
          node = item;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return node;
      }
    } else {
      // Scalar: nothing left to descend into.
      return node;
    }
  }
  return node;
}

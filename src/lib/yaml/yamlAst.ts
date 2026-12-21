/**
 * YAML AST helpers used to place ajv errors on the right node: JSON Pointer
 * key paths (with the ~1/~0 unescaping), node lookup and node/source ranges.
 * Used by @src/features/diagnostic and @src/features/codeaction.
 */
import * as vscode from "vscode";
import * as YAML from "yaml";
import { isMap, isScalar } from "yaml";
import type { ParsedNode } from "yaml";

/**
 * Convert a JSON Pointer segment to a map key: numeric segments become array indices.
 * @param segment The JSON Pointer segment to convert.
 * @returns The converted key.
 */
export function toKey(segment: string): string | number {
  return /^\d+$/.test(segment) ? Number(segment) : segment;
}

/**
 * Split a JSON Pointer instance path into key path segments, unescaping the
 * `~1` (to `/`) and `~0` (to `~`) escapes.
 * @param instancePath The JSON Pointer path (e.g. "/services/web/image").
 * @returns The list of key segments.
 */
export function pointerKeys(instancePath: string): Array<string | number> {
  return (instancePath || "")
    .split("/")
    .filter(Boolean)
    .map((segment: string) =>
      toKey(segment.replace(/~1/g, "/").replace(/~0/g, "~")),
    );
}

/**
 * Look up a node by key path in the YAML AST, returning null on any failure.
 * @param yamlDoc The parsed YAML document.
 * @param keys The key path to the node.
 * @returns The node or null.
 */
export function getNode(
  yamlDoc: YAML.Document.Parsed,
  keys: Array<string | number>,
): ParsedNode | null {
  try {
    return (yamlDoc.getIn(keys, true) ?? null) as ParsedNode | null;
  } catch {
    return null;
  }
}

/**
 * Range of a YAML AST node, or null when the node has no source range.
 * @param document The document containing the YAML.
 * @param node The YAML AST node.
 * @returns The range of the node or null.
 */
export function nodeRange(
  document: vscode.TextDocument,
  node: ParsedNode | null | undefined,
): vscode.Range {
  if (node && Array.isArray(node.range)) {
    // node.range[0] => start position
    // node.range[1] => value-end position
    return rangeFromOffsets(
      document,
      node.range[0],
      node.range[node.range.length - 1],
    );
  }
  return rangeFromOffsets(document, 0, 0);
}

/**
 * Range of the KEY node ending a key path, when the path resolves to a pair
 * of a mapping (used to underline the key rather than its value).
 * @param document The document containing the YAML.
 * @param yamlDoc The parsed YAML document.
 * @param keys The key path whose last segment names the key.
 * @returns The range of the key node, or null.
 */
export function keyRangeAt(
  document: vscode.TextDocument,
  yamlDoc: YAML.Document.Parsed,
  keys: Array<string | number>,
): vscode.Range | null {
  const lastKey = keys[keys.length - 1];
  if (typeof lastKey !== "string") {
    return null;
  }
  const parent = getNode(yamlDoc, keys.slice(0, -1));
  if (!isMap(parent)) {
    return null;
  }
  const pair = parent.items.find(
    (item) =>
      item.key && isScalar(item.key) && String(item.key.value) === lastKey,
  );
  return pair?.key ? nodeRange(document, pair.key) : null;
}

/**
 * Convert byte offsets into a Range, falling back to the document start.
 * If start is strictly bigger than end, they are swapped.
 * @param document The document containing the YAML.
 * @param start The starting offset.
 * @param end The ending offset.
 * @returns The range of the node or null.
 */
export function rangeFromOffsets(
  document: vscode.TextDocument,
  start: unknown,
  end: unknown,
): vscode.Range {
  if (typeof start !== "number" || typeof end !== "number" || start == end) {
    return new vscode.Range(0, 0, 0, 0);
  } else if (start > end) {
    return new vscode.Range(
      document.positionAt(end),
      document.positionAt(start),
    );
  }
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

/**
 * Range covering the given line including its newline, so deleting it does
 * not leave an empty line behind (the last line is deleted up to its end).
 * Uses only getText(), not lineAt(), so the fake documents in the tests can
 * stay minimal.
 * @param document The document the line belongs to.
 * @param line The 0-based line index.
 * @returns The range spanning the whole line plus its newline.
 */
export function wholeLineRange(
  document: vscode.TextDocument,
  line: number,
): vscode.Range {
  const lines = document.getText().split("\n");
  const start = new vscode.Position(line, 0);
  if (line + 1 < lines.length) {
    return new vscode.Range(start, new vscode.Position(line + 1, 0));
  }
  return new vscode.Range(
    start,
    new vscode.Position(line, lines[line]?.length ?? 0),
  );
}

/**
 *
 */
import * as vscode from "vscode";
import type { ParsedNode } from "yaml";

/**
 * Convert source offsets into a VS Code range. The `yaml` package emits
 * UTF-16 offsets, which is exactly what positionAt expects.
 * @param document The document the offsets refer to.
 * @param start The starting offset.
 * @param end The ending offset.
 * @returns The range.
 */
export function rangeOfOffsets(
  document: vscode.TextDocument,
  start: number,
  end: number,
): vscode.Range {
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

/**
 * Range of a YAML AST node (its `range` is `[start, end, ...]`).
 * @param document The document the offsets refer to.
 * @param node The AST node.
 * @returns The range of the node.
 */
export function rangeOf(
  document: vscode.TextDocument,
  node: ParsedNode | null | undefined,
): vscode.Range {
  return rangeOfOffsets(document, node?.range?.[0] ?? 0, node?.range?.[1] ?? 0);
}

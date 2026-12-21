/**
 * Range covering functions, to help retreiving whole lines from a document.
 */
import * as vscode from "vscode";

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

/**
 * VS Code code action provider: quick fixes for the diagnostics this
 * extension reports.
 *
 * Currently one fix: the diagnostic warning about the obsolete top-level
 * `version:` key (see OBSOLETE_VERSION_MESSAGE in the diagnostic constants)
 * gets a preferred "Remove obsolete 'version' key" action that deletes the
 * whole line. The fix is matched by source + exact message, so diagnostics
 * from other extensions and unrelated compose diagnostics never trigger it.
 */
import * as vscode from "vscode";

import {
  DIAGNOSTIC_SOURCE,
  OBSOLETE_VERSION_MESSAGE,
} from "@src/features/diagnostic/diagnosticConstants";

/** Title of the quick fix offered on the obsolete-`version` warning. */
const REMOVE_VERSION_TITLE = "Remove obsolete 'version' key";

/**
 * Range covering the given line including its newline, so deleting it does
 * not leave an empty line behind (the last line is deleted up to its end).
 * Uses only getText(): the fake documents in the tests have no lineAt().
 * @param document The document the line belongs to.
 * @param line The 0-based line index.
 * @returns The range spanning the whole line plus its newline.
 */
function wholeLineRange(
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

export class CodeActionProvider implements vscode.CodeActionProvider {
  /**
   * Offer a quick fix for every supported diagnostic found in the requested
   * range (VS Code passes the diagnostics overlapping it in context).
   * @param document The document the action applies to.
   * @param _range The range requested (unused; context.diagnostics is used).
   * @param context The code action context with the candidate diagnostics.
   * @returns The quick fixes, empty when none applies.
   */
  public provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diagnostic of context.diagnostics) {
      if (
        diagnostic.source !== DIAGNOSTIC_SOURCE ||
        diagnostic.message !== OBSOLETE_VERSION_MESSAGE
      ) {
        continue;
      }
      const action = new vscode.CodeAction(
        REMOVE_VERSION_TITLE,
        vscode.CodeActionKind.QuickFix,
      );
      action.isPreferred = true;
      action.edit = new vscode.WorkspaceEdit();
      action.edit.delete(
        document.uri,
        wholeLineRange(document, diagnostic.range.start.line),
      );
      actions.push(action);
      // At most one obsolete-version warning is reported per document.
      break;
    }
    return actions;
  }
}

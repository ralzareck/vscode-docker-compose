/**
 * Status bar items for the active Compose schema:
 * - the source item ("bundled", "cached" or "downloaded" — the labels the
 *   ValidatorService assigns at compile time); clicking it runs the
 *   "Update Compose Schema" command, so the update path is discoverable
 *   without digging through the command palette.
 * - a "show schema" item that opens the active schema content (see the
 *   "Show Compose Schema" command in extension.ts).
 * Both are hidden when no schema could be loaded: validation, hover and
 * completion are disabled then, so there is nothing to show or update.
 */
import * as vscode from "vscode";

import { CompiledValidator } from "@src/schema/validator";

/** Text of the status bar item, per schema source. */
const SOURCE_LABELS: Record<string, string> = {
  bundled: "$(book) compose-spec: bundled",
  cached: "$(cloud-download) compose-spec: cached",
  downloaded: "$(cloud-download) compose-spec: downloaded",
};

export class SchemaStatusBar {
  private readonly item: vscode.StatusBarItem;
  private readonly showItem: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100,
    );
    this.item.command = "docker-compose-syntax.updateSchema";

    // Sits just left of the source item; opens the active schema content.
    this.showItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      99,
    );
    this.showItem.text = "$(json)";
    this.showItem.command = "docker-compose-syntax.showSchema";
    this.showItem.tooltip =
      "Docker Compose Syntax: open the active schema content";
  }

  /**
   * Reflect the active schema in the status bar; hides both items when no
   * schema could be loaded (validation, hover and completion are disabled
   * then, so there is nothing useful to show, open or update).
   * @param validator The active compiled validator, or null.
   */
  public update(validator: CompiledValidator | null): void {
    if (!validator) {
      this.item.hide();
      this.showItem.hide();
      return;
    }
    this.item.text = SOURCE_LABELS[validator.source] ?? validator.source;
    this.item.tooltip = `Docker Compose Syntax: active schema ${validator.version}\nClick to download a fresh schema.`;
    this.item.show();
    this.showItem.show();
  }

  public dispose(): void {
    this.item.dispose();
    this.showItem.dispose();
  }
}

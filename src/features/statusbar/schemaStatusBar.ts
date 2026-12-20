/**
 * Status bar item showing which Compose schema is active ("bundled",
 * "cached" or "downloaded" — the labels the ValidatorService assigns at
 * compile time). Clicking it runs the "Update Compose Schema" command, so
 * the update path is discoverable without digging through the command
 * palette.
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

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100,
    );
    this.item.command = "docker-compose-syntax.updateSchema";
  }

  /**
   * Reflect the active schema in the status bar; hides the item when no
   * schema could be loaded (validation, hover and completion are disabled
   * then, so there is nothing useful to show or update).
   * @param validator The active compiled validator, or null.
   */
  public update(validator: CompiledValidator | null): void {
    if (!validator) {
      this.item.hide();
      return;
    }
    this.item.text = SOURCE_LABELS[validator.source] ?? validator.source;
    this.item.tooltip = `Docker Compose Syntax: active schema ${validator.version}\nClick to download a fresh schema.`;
    this.item.show();
  }

  public dispose(): void {
    this.item.dispose();
  }
}

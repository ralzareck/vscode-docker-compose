/**
 * Status bar items for the active Compose schema:
 * - the source item ("bundled", "cached" or "downloaded" — the labels the
 *   ValidatorService assigns at compile time); clicking it runs the
 *   "Update Compose Schema" command, so the update path is discoverable
 *   without digging through the command palette.
 * - a "show schema" item that opens the active schema content (see the
 *   "Show Compose Schema" command in extension.ts).
 * Both are hidden when no schema could be loaded (validation, hover and
 * completion are disabled then, so there is nothing to show or update) and
 * when the active editor is not a compose document — like every other
 * feature, the status bar is scoped to compose files, not global.
 */
import * as vscode from "vscode";

import { isComposeDocument } from "@src/lib/config";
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
  /** The schema reflected by the items, or null when none is loaded. */
  private validator: CompiledValidator | null = null;
  /** The active editor's document as last reported by extension.ts. */
  private document: vscode.TextDocument | undefined;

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
   * Reflect the active schema in the status bar. Text and tooltip follow the
   * schema immediately; visibility is decided in refresh() and also depends
   * on the active editor, which extension.ts reports separately.
   * @param validator The active compiled validator, or null.
   */
  public update(validator: CompiledValidator | null): void {
    this.validator = validator;
    this.refresh();
  }

  /**
   * Report the active editor's document (called by extension.ts on every
   * active-editor change, once at activation). Both items are visible only
   * while a compose document is active: the schema they describe is only
   * applied to compose files, so the items would be pure noise otherwise.
   * @param document The active editor's document, or undefined when no
   *   editor is focused (e.g. right after activation).
   */
  public setActiveDocument(document: vscode.TextDocument | undefined): void {
    this.document = document;
    this.refresh();
  }

  /** Recompute text/tooltip and visibility from the stored state. */
  private refresh(): void {
    if (!this.validator) {
      // No schema: validation, hover and completion are disabled, so there
      // is nothing useful to show, open or update.
      this.item.hide();
      this.showItem.hide();
      return;
    }
    this.item.text =
      SOURCE_LABELS[this.validator.source] ?? this.validator.source;
    this.item.tooltip = `Docker Compose Syntax: active schema ${this.validator.version}\nClick to download a fresh schema.`;
    if (this.document && isComposeDocument(this.document)) {
      this.item.show();
      this.showItem.show();
    } else {
      this.item.hide();
      this.showItem.hide();
    }
  }

  public dispose(): void {
    this.item.dispose();
    this.showItem.dispose();
  }
}

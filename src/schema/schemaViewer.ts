/**
 * Read-only viewer for the active schema content, served under the custom
 * `compose-schema:` scheme by a TextDocumentContentProvider. The content is
 * kept in memory, so a schema update refreshes already-open viewers in place
 * (a single tab, no untitled document to save).
 *
 * The "Show Compose Schema" command (wired to the (json) status bar item in
 * extension.ts) updates the served content and opens the viewer document.
 */
import * as vscode from "vscode";

import { SchemaRoot } from "@src/lib/schemaLookup";

/** URI scheme of the read-only schema viewer. */
export const SCHEMA_SCHEME = "compose-schema";

/** Constant URI of the schema document, so a single tab is reused. */
export const SCHEMA_URI_STRING = `${SCHEMA_SCHEME}://schema/compose-spec.json`;

/** The vscode.Uri of the schema viewer document. */
export function schemaUri(): vscode.Uri {
  return vscode.Uri.parse(SCHEMA_URI_STRING);
}

export class SchemaViewer implements vscode.TextDocumentContentProvider {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri>();

  public readonly onDidChange = this.onDidChangeEmitter.event;

  private schema: SchemaRoot | null = null;

  /**
   * The JSON served to the viewer; empty until a schema is set (VS Code
   * forbids the extension from being the one to close the document, but the
   * command never opens it in that state anyway).
   * @returns The pretty-printed active schema, or an empty string.
   */
  public provideTextDocumentContent(_uri: vscode.Uri): string {
    return this.schema ? JSON.stringify(this.schema, null, 2) : "";
  }

  /**
   * Serve the given schema and refresh viewers that are already open: the
   * content is read from memory on every (re)load, so firing onDidChange is
   * enough — no second tab is opened.
   * @param schema The active schema, or null when nothing is loaded.
   */
  public setSchema(schema: SchemaRoot | null): void {
    this.schema = schema;
    this.onDidChangeEmitter.fire(schemaUri());
  }

  /**
   * Whether a viewer document is currently open in an editor: lets callers
   * limit notices to the case where the refresh actually happened under the
   * user's eyes.
   * @returns True when a compose-schema: document is open.
   */
  public isOpen(): boolean {
    return vscode.workspace.textDocuments.some(
      (document) => document.uri.scheme === SCHEMA_SCHEME,
    );
  }

  public dispose(): void {
    this.onDidChangeEmitter.dispose();
  }
}

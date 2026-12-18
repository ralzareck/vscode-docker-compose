/**
 * Cache provider for the schema: persists the JSON text of the schema the
 * user downloaded with the "Update Compose Schema" command in the extension's
 * globalState, so it survives window reloads.
 *
 * Deliberately thin: it stores and retrieves text only. Parsing the text
 * stays in the Schema class, and the "cached schema no longer compiles,
 * discard it" policy stays in the loadValidator() orchestration, so this
 * class stays trivially testable and free of ajv/UI concerns.
 */
import * as vscode from "vscode";
import { SCHEMA_STATE_KEY } from "@src/lib/constants";

export class SchemaCache {
  constructor(private readonly state: vscode.Memento) {}

  /**
   * The cached schema JSON text, or undefined when nothing was cached.
   * @returns The cached JSON text, or undefined.
   */
  public getText(): string | undefined {
    return this.state.get<string>(SCHEMA_STATE_KEY);
  }

  /**
   * Persist the JSON text of a downloaded schema.
   * @param text The JSON text to cache.
   * @returns Completion signal for the underlying state update.
   */
  public save(text: string): Thenable<void> {
    return this.state.update(SCHEMA_STATE_KEY, text);
  }

  /**
   * Drop the cached schema (e.g. it no longer compiles).
   * @returns Completion signal for the underlying state update.
   */
  public remove(): Thenable<void> {
    return this.state.update(SCHEMA_STATE_KEY, undefined);
  }
}

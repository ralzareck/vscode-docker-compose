/**
 * The schema itself: parse schema JSON text, read the schema bundled with the
 * extension, and hold the currently active schema object (used by the hover
 * and completion providers).
 *
 * It deliberately knows nothing about ajv (compilation lives in the
 * ValidatorService) or about the globalState cache (persistence lives in the
 * SchemaCache); orchestration of the three lives in @src/schemaProvider.
 */
import * as fs from "fs";
import * as vscode from "vscode";
import { SchemaRoot } from "@src/lib/schemaLookup";
import { describeError } from "@src/lib/errors/describeError";
import { Logger } from "@src/lib/logger/logProvider";

const logger = Logger.getInstance();

export class Schema {
  /** The currently active schema object, or null before a successful load. */
  private current: SchemaRoot | null = null;

  /**
   * The currently active schema object, or null before a successful load.
   * @returns The active schema object or null.
   */
  public get(): SchemaRoot | null {
    return this.current;
  }

  /**
   * Replace the active schema (null clears it, e.g. when nothing compiles).
   * @param schema The schema to activate, or null to clear.
   */
  public set(schema: SchemaRoot | null): void {
    this.current = schema;
  }

  /**
   * Parse a JSON string, returning null on anything that is not valid JSON.
   * @param text The JSON string to parse.
   * @returns The parsed object or null.
   */
  public parse(text: string | undefined | null): SchemaRoot | null {
    // No text at all (e.g. nothing cached because "Update Compose Schema" was
    // never run) is the normal case, not worth a warning.
    if (typeof text !== "string") {
      return null;
    } else {
      try {
        const parsed = JSON.parse(text) as SchemaRoot;
        logger.debug("Schema text parsed as JSON");
        return parsed;
      } catch {
        logger.warn("Schema text is not valid JSON");
        return null;
      }
    }
  }

  /**
   * Read and parse the schema bundled with the extension.
   * @param context The extension context provided by VSCode.
   * @returns The parsed schema, or null when it cannot be read or parsed.
   */
  public readBundled(context: vscode.ExtensionContext): SchemaRoot | null {
    try {
      return this.parse(
        fs.readFileSync(
          context.asAbsolutePath("schemas/compose-spec.json"),
          "utf8",
        ),
      );
    } catch (error) {
      logger.error(
        `Cannot load bundled schema: ${describeError(error)}`,
      );
      return null;
    }
  }
}

/**
 * Schema text handling: parse schema JSON text and read the schema bundled
 * with the extension. Both are pure functions with no state — the currently
 * active schema object is held by the orchestrator,
 * @src/schema/schemaProvider.
 *
 * These functions deliberately know nothing about ajv (compilation lives in
 * the ValidatorService) or about the globalState cache (persistence lives in
 * the SchemaCache).
 */
import * as fs from "fs";
import * as vscode from "vscode";
import { SchemaRoot } from "@src/lib/schemaLookup";
import { describeError } from "@src/lib/errors/describeError";
import { Logger } from "@src/lib/logger/logProvider";

const logger = Logger.getInstance();

/**
 * Parse a JSON string, returning null on anything that is not valid JSON.
 * @param text The JSON string to parse.
 * @returns The parsed object or null.
 */
export function parseSchema(
  text: string | undefined | null,
): SchemaRoot | null {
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
export function readBundledSchema(
  context: vscode.ExtensionContext,
): SchemaRoot | null {
  try {
    return parseSchema(
      fs.readFileSync(
        context.asAbsolutePath("schemas/compose-spec.json"),
        "utf8",
      ),
    );
  } catch (error) {
    logger.error(`Cannot load bundled schema: ${describeError(error)}`);
    return null;
  }
}

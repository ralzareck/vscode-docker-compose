/**
 * Schema management: build and cache the compiled ajv validator, and
 * implement the "Update Compose Schema" command.
 *
 * State lives in this module; other modules access it through getValidator()
 * and getSchema(). updateSchema() deliberately does not trigger
 * re-validation or show the success message itself — the command wiring in
 * extension.ts does that — so this module has no dependency on the
 * validation module. The network download itself lives in ./lib/download.
 */
import * as fs from "fs";
import * as vscode from "vscode";
import { Ajv2020 } from "ajv/dist/2020";
import {
  AJV_OPTIONS,
  DEFAULT_SCHEMA_URL,
  SCHEMA_STATE_KEY,
} from "@src/lib/constants";
import { SchemaRoot } from "@src/lib/schemaLookup";
import { fetchJson } from "@src/lib/download";
import {
  getDownloadError,
  DownloadErrorCodes,
} from "@src/lib/errors/downloadErrors";
import { getConfig } from "@src/lib/config";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

/** Compiled ajv validator, or null if loading/compilation failed. */
interface Validator {
  validate: ReturnType<Ajv2020["compile"]>;
  version: string;
}

let validator: Validator | null = null;
/** The currently active schema object (also used by the hover provider). */
let schema: SchemaRoot | null = null;

/**
 * The compiled validator, or null when no schema is loaded.
 * @returns The compiled validator or null.
 */
export function getValidator(): Validator | null {
  return validator;
}

/**
 * The currently active schema object, or null before a successful load.
 * @returns The active schema object or null.
 */
export function getSchema(): SchemaRoot | null {
  return schema;
}

/**
 * Parse a JSON string, returning null on anything that is not valid JSON.
 * @param text The JSON string to parse.
 * @returns The parsed object or null.
 */
function parseSchemaJson(text: string | undefined | null): SchemaRoot | null {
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
 * Compile a schema with Ajv2020, which also acts as a sanity check on the
 * schema itself. Returns null (and logs why) when it does not compile.
 * @param candidate The parsed schema.
 * @param label Where the schema comes from, for the log message.
 * @returns The compiled validator, or null.
 */
function compileSchema(candidate: SchemaRoot, label: string): Validator | null {
  try {
    const compiled: Validator = {
      validate: new Ajv2020(AJV_OPTIONS).compile(candidate),
      version:
        typeof candidate.$id === "string" ? candidate.$id : "compose_spec.json",
    };
    logger.debug(`Compiled ${label} schema (${compiled.version})`);
    return compiled;
  } catch (error) {
    logger.error(
      `Cannot compile ${label} schema: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Read and parse the schema bundled with the extension.
 * @param context The extension context provided by VSCode.
 * @returns The parsed schema, or null when it cannot be read or parsed.
 */
function readBundledSchema(
  context: vscode.ExtensionContext,
): SchemaRoot | null {
  try {
    return parseSchemaJson(
      fs.readFileSync(
        context.asAbsolutePath("schemas/compose-spec.json"),
        "utf8",
      ),
    );
  } catch (error) {
    logger.error(
      `Cannot load bundled schema: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Build the schema validator: prefer a schema previously downloaded with the
 * "Update Compose Schema" command (cached in globalState), fall back to the
 * bundled schemas/compose-spec.json (only read when needed).
 *
 * A cached schema that no longer compiles (e.g. after an ajv upgrade) is
 * dropped from globalState and the user is warned once, instead of being
 * recompiled and failing silently at every activation.
 *
 * When nothing compiles, both the validator and the schema are cleared so
 * hover and completion never use a schema validation rejects.
 * @param context The extension context provided by VSCode.
 */
export function loadValidator(context: vscode.ExtensionContext): void {
  // Parse the schema given by the context SCHEMA_STATE_KEY
  const cached = parseSchemaJson(
    context.globalState.get<string>(SCHEMA_STATE_KEY),
  );
  if (cached) {
    const compiled = compileSchema(cached, "cached");
    if (compiled) {
      validator = compiled;
      schema = cached;
      logger.info("Using the downloaded (cached) schema");
      return;
    }
    void context.globalState.update(SCHEMA_STATE_KEY, undefined);
    void vscode.window.showWarningMessage(
      "Docker Compose Syntax: the downloaded schema no longer compiles and was discarded; using the bundled schema.",
    );
  }

  const bundled = readBundledSchema(context);
  validator = bundled ? compileSchema(bundled, "bundled") : null;
  schema = validator ? bundled : null;
  if (validator) {
    logger.info("Using the bundled schema");
  } else {
    logger.error(
      "No usable schema: validation, hover and completion are disabled",
    );
  }
}

/**
 * "Update Compose Schema" command: fetch the schema from the configured URL
 * and verify it compiles before replacing the working copy, then persist it
 * in globalState and activate it. Returns the version of the newly loaded
 * schema, or null when the download or compilation failed (the user is
 * shown an error message in that case).
 * @param context The extension context provided by VSCode.
 * @returns The version of the newly loaded schema, or null on failure.
 */
export async function updateSchema(
  context: vscode.ExtensionContext,
): Promise<string | null> {
  const url: string = getConfig("schemaUrl", DEFAULT_SCHEMA_URL);

  let downloaded: SchemaRoot;
  try {
    // A failing download can take ~30 s (timeout, one retry): show progress,
    // and let the user cancel it instead of waiting it out.
    downloaded = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Docker Compose Syntax: downloading the Compose schema…",
        cancellable: true,
      },
      (_progress, token) => fetchJson(url, token),
    );
    logger.info(`Schema downloaded from ${url}`);
  } catch (error) {
    if (error instanceof Error) {
      const downloadType = getDownloadError(error);
      if (downloadType === DownloadErrorCodes.CANCELLED) {
        logger.info(`Schema download from ${url} cancelled`);
        await vscode.window.showInformationMessage(
          "Docker Compose Syntax: schema download cancelled. Validation keeps using the current schema.",
        );
      } else if (downloadType === DownloadErrorCodes.TRANSPORT) {
        const codeSuffix = downloadType ? ` [${downloadType}]` : "";
        logger.error(
          `Schema download from ${url} failed: ${error instanceof Error ? error.message : String(error)}${codeSuffix}`,
        );
        // Parser-level errors ("Parse Error", HPE_* codes) typically mean a
        // proxy, VPN or TLS-inspecting antivirus intercepted the connection.
        // Say so, and make clear that validation continues with the bundled schema.
        const proxyHint =
          " This usually means a proxy, VPN or antivirus is intercepting the connection.";
        await vscode.window.showErrorMessage(
          `Docker Compose Syntax: could not fetch schema from ${url}: ${error instanceof Error ? error.message : String(error)}.${proxyHint} Validation keeps using the bundled schema.`,
        );
      }
    }
    return null;
  }

  // Compiled once: the result becomes the active validator directly.
  const compiled = compileSchema(downloaded, "downloaded");
  if (!compiled) {
    await vscode.window.showErrorMessage(
      "Docker Compose Syntax: downloaded schema is not valid (see the output log).",
    );
    return null;
  }

  await context.globalState.update(
    SCHEMA_STATE_KEY,
    JSON.stringify(downloaded),
  );
  validator = compiled;
  schema = downloaded;
  return compiled.version;
}

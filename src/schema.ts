/**
 * Schema management orchestration: wire the cache provider (SchemaCache), the
 * schema (Schema) and the compiled validator (ValidatorService) together, and
 * implement the "Update Compose Schema" command.
 *
 * State lives in the three collaborating classes; other modules access it
 * through getValidator() and getSchema(). updateSchema() deliberately does not
 * trigger re-validation or show the success message itself — the command
 * wiring in extension.ts does that — so this module has no dependency on the
 * validation module. The network download itself lives in ./lib/download.
 */
import * as vscode from "vscode";
import { DEFAULT_SCHEMA_URL } from "@src/lib/constants";
import { SchemaRoot } from "@src/lib/schemaLookup";
import { fetchJson } from "@src/lib/download";
import {
  getDownloadError,
  DownloadErrorCodes,
} from "@src/lib/errors/downloadErrors";
import { getConfig } from "@src/lib/config";

import { Logger } from "@src/lib/logger/logProvider";
import { SchemaCache } from "@src/lib/schemaCache";
import { Schema } from "@src/lib/schema";
import { ValidatorService } from "@src/lib/validator";

const logger = Logger.getInstance();

// Composition root: one instance of each collaborator for the extension
// lifetime; getValidator() / getSchema() expose their state to the providers.
const schemaStore = new Schema();
const validatorService = new ValidatorService();

/**
 * The compiled validator, or null when no schema is loaded.
 * @returns The compiled validator or null.
 */
export function getValidator(): ReturnType<ValidatorService["get"]> {
  return validatorService.get();
}

/**
 * The currently active schema object, or null before a successful load.
 * @returns The active schema object or null.
 */
export function getSchema(): SchemaRoot | null {
  return schemaStore.get();
}

/**
 * Build the schema validator: prefer a schema previously downloaded with the
 * "Update Compose Schema" command (restored through the SchemaCache), fall
 * back to the bundled schemas/compose-spec.json (only read when needed).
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
  const cache = new SchemaCache(context.globalState);

  // Parse the schema given by the context SCHEMA_STATE_KEY
  const cached = schemaStore.parse(cache.getText());
  if (cached) {
    const compiled = validatorService.compile(cached, "cached");
    if (compiled) {
      validatorService.set(compiled);
      schemaStore.set(cached);
      logger.info("Using the downloaded (cached) schema");
      return;
    }
    void cache.remove();
    void vscode.window.showWarningMessage(
      "Docker Compose Syntax: the downloaded schema no longer compiles and was discarded; using the bundled schema.",
    );
  }

  const bundled = schemaStore.readBundled(context);
  const compiled = bundled
    ? validatorService.compile(bundled, "bundled")
    : null;
  validatorService.set(compiled);
  schemaStore.set(compiled ? bundled : null);
  if (compiled) {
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
 * through the SchemaCache and activate it. Returns the version of the newly
 * loaded schema, or null when the download or compilation failed (the user is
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
  const compiled = validatorService.compile(downloaded, "downloaded");
  if (!compiled) {
    await vscode.window.showErrorMessage(
      "Docker Compose Syntax: downloaded schema is not valid (see the output log).",
    );
    return null;
  }

  const cache = new SchemaCache(context.globalState);
  await cache.save(JSON.stringify(downloaded));
  validatorService.set(compiled);
  schemaStore.set(downloaded);
  return compiled.version;
}

/**
 * Access to the extension settings: every read goes through getConfig() so
 * the configuration section name lives in exactly one place.
 */
import * as vscode from "vscode";

import {
  COMPOSE_FILENAME_PATTERN,
  COMPOSE_YML_FILENAME_PATTERN,
  JINJA_LANGUAGE_ID,
  MAX_FILE_BYTES,
} from "@src/lib/constants";

/** The extension's configuration section in package.json. */
const CONFIG_SECTION = "dockerComposeSyntax";

/**
 * True when a bare file name is a compose file name.
 * @param fileName The file name (no directory).
 * @param includeYml Whether `.yml` names count too (the includeYml setting).
 * @returns True for names such as compose.yaml, docker-compose.override.yaml, or (with includeYml) compose.yml.
 */
function isComposeFileName(fileName: string, includeYml: boolean): boolean {
  return (
    COMPOSE_FILENAME_PATTERN.test(fileName) ||
    (includeYml && COMPOSE_YML_FILENAME_PATTERN.test(fileName))
  );
}

/**
 * Decide whether a document should be validated, and return the reason for
 * logging. Matches either the dedicated `docker-compose` language id or a
 * compose file name (when the language id is plain `yaml`; `.yml` names only
 * with the `dockerComposeSyntax.includeYml` setting). Returns null for
 * documents this extension should ignore.
 * @param document The document to check.
 * @returns A string describing why the document is a compose file, or null.
 */
export function isComposeDocument(
  document: vscode.TextDocument,
): string | null {
  if (document.languageId === "docker-compose") {
    return "language mode docker-compose selected";
  }
  if (document.languageId === JINJA_LANGUAGE_ID) {
    return "language mode jinja-docker-compose selected";
  }
  const fileName = String(document.fileName || "")
    .split(/[\\/]/)
    .pop();
  const includeYml = getConfig<boolean>("includeYml", false) === true;
  if (fileName && isComposeFileName(fileName, includeYml)) {
    return `file name match (${fileName})`;
  }
  return null;
}

/**
 * True when the document uses the dedicated Jinja compose language mode:
 * only those documents go through the Jinja substitution (inline template
 * tokens are tolerated); plain compose files are validated as-is.
 * @param document The document to check.
 * @returns True when the language id is `jinja-docker-compose`.
 */
export function isJinjaComposeDocument(document: vscode.TextDocument): boolean {
  return document.languageId === JINJA_LANGUAGE_ID;
}

/**
 * True when a document text exceeds MAX_FILE_BYTES. Measured in real UTF-8
 * bytes (not UTF-16 code units) so the limit is content-independent.
 * @param text The document text.
 * @returns True if the text is too large to parse or validate.
 */
export function isTooLarge(text: string): boolean {
  return Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES;
}

/**
 * Read one setting from the extension's configuration section.
 * @param key The setting key (e.g. 'includeYml').
 * @param defaultValue The value returned when the setting is unset.
 * @returns The configured value, or the default.
 */
export function getConfig<T>(key: string, defaultValue: T): T {
  return vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<T>(key, defaultValue);
}

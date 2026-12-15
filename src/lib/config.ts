/**
 * Access to the extension settings: every read goes through getConfig() so
 * the configuration section name lives in exactly one place.
 */
import * as vscode from 'vscode';

/** The extension's configuration section in package.json. */
const CONFIG_SECTION = 'dockerComposeSyntax';

/** Source name shown next to diagnostics in the Problems panel. */
export const DIAGNOSTIC_SOURCE = 'docker-compose-syntax';

/** Key under context.globalState where a user-downloaded schema is cached. */
export const SCHEMA_STATE_KEY = 'dockerComposeSyntax.customSchema';

/**
 * Alias-expansion budget for YAML -> JS conversion (the `yaml` package's
 * `maxAliasCount`). Its default of 100 is far too low for real compose files:
 * one anchor referenced by ~100 services already exceeds it. The budget still
 * bounds "billion laughs" style documents, which are bounded by MAX_FILE_BYTES
 * on top of this.
 */
export const MAX_ALIAS_COUNT = 10000;

/** Upper bound on diagnostics reported per document. */
export const MAX_DIAGNOSTICS = 50;

/** Files larger than this (bytes) are skipped to keep the extension responsive. */
export const MAX_FILE_BYTES = 2000000;

/**
 * Upper bound (bytes) for a schema downloaded by the "Update Compose Schema"
 * command, so a misconfigured or hostile URL cannot exhaust memory. The
 * bundled spec schema is ~90 kB, so 10 MB is a generous ceiling.
 */
export const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Fallback recognition when the language id is plain `yaml` (e.g. claimed by
 * another extension or a files.associations entry): match compose file names
 * such as compose.yaml, docker-compose.override.yaml or compose.prod.yaml.j2.
 * The separator part must start with a dot or dash, so unrelated names like
 * composer.yaml or composes.yaml do not match. Deliberately .yaml-only —
 * .yml files are not claimed.
 */
export const COMPOSE_FILENAME_PATTERN = /^(?:docker-)?compose(?:[.-][\w.-]+)?\.yaml(?:\.j2)?$/i;

/**
 * Glob equivalents of COMPOSE_FILENAME_PATTERN, used for the plain-`yaml`
 * document selector of the hover and completion providers. Keep in sync with
 * `filenamePatterns` in package.json (which cannot import this file).
 */
export const COMPOSE_FILE_GLOBS = ['compose', 'docker-compose'].flatMap(base =>
  [`${base}.yaml`, `${base}.*.yaml`, `${base}-*.yaml`].flatMap(name => [`**/${name}`, `**/${name}.j2`])
);

/**
 * `.yml` flavour of COMPOSE_FILENAME_PATTERN. Only honoured when the
 * `dockerComposeSyntax.includeYml` setting is on: `.yml` names are shared with
 * other tools (and claimed by other extensions), so they are opt-in.
 */
export const COMPOSE_YML_FILENAME_PATTERN = /^(?:docker-)?compose(?:[.-][\w.-]+)?\.yml$/i;

/** Glob equivalents of COMPOSE_YML_FILENAME_PATTERN (document selector). */
export const COMPOSE_YML_GLOBS = ['compose', 'docker-compose'].flatMap(base =>
  [`${base}.yml`, `${base}.*.yml`, `${base}-*.yml`].map(name => `**/${name}`)
);

/**
 * ajv configuration shared by the bundled and downloaded schema compilations:
 * allErrors reports every violation, strict: false tolerates the spec's
 * informal keywords, allowUnionTypes accepts array "type" values.
 */
export const AJV_OPTIONS = { allErrors: true, strict: false, allowUnionTypes: true };

/** Default source the "Update Compose Schema" command downloads from. */
export const DEFAULT_SCHEMA_URL =
  'https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json';

/**
 * True when a bare file name is a compose file name.
 * @param fileName The file name (no directory).
 * @param includeYml Whether `.yml` names count too (the includeYml setting).
 * @returns True for names such as compose.yaml, docker-compose.override.yaml, or (with includeYml) compose.yml.
 */
export function isComposeFileName(fileName: string, includeYml: boolean): boolean {
  return COMPOSE_FILENAME_PATTERN.test(fileName) || (includeYml && COMPOSE_YML_FILENAME_PATTERN.test(fileName));
}

/**
 * True when a document text exceeds MAX_FILE_BYTES. Measured in real UTF-8
 * bytes (not UTF-16 code units) so the limit is content-independent.
 * @param text The document text.
 * @returns True if the text is too large to parse or validate.
 */
export function isTooLarge(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES;
}

/**
 * Read one setting from the extension's configuration section.
 * @param key The setting key (e.g. 'includeYml').
 * @param defaultValue The value returned when the setting is unset.
 * @returns The configured value, or the default.
 */
export function getConfig<T>(key: string, defaultValue: T): T {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<T>(key, defaultValue);
}

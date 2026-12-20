/**
 * Constants for Diagnostic Provider.
 */

/** URI schemes a compose document may live in to be validated: real files,
 * unsaved buffers and remote windows. Read-only views (git diffs, merge
 * editors, extension output) are skipped so their diagnostics do not
 * duplicate the ones on the underlying file. */
export const VALID_URI_SCHEMES = ["file", "untitled", "vscode-remote"];

/** Jinja2 templates: highlighted, but not valid YAML, so never validated. */
export const TEMPLATE_SUFFIX = /\.j2$/i;

/** Source name shown next to diagnostics in the Problems panel. */
export const DIAGNOSTIC_SOURCE = "docker-compose-syntax";

/** Message of the warning on the obsolete top-level `version:` key. Shared
 * with the code action provider, which offers a fix for exactly this
 * diagnostic. */
export const OBSOLETE_VERSION_MESSAGE =
  "'version' is obsolete: Docker Compose ignores it and prints a warning. Remove it.";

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

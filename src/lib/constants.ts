/**
 * Global constants
 */

/** Key under context.globalState where a user-downloaded schema is cached. */
export const SCHEMA_STATE_KEY = "dockerComposeSyntax.customSchema";

/** Key under context.globalState holding when the cached schema was
 * downloaded (epoch ms), used by the auto-update staleness check. */
export const SCHEMA_UPDATED_KEY = "dockerComposeSyntax.customSchemaUpdatedAt";

/** Files larger than this (bytes) are skipped to keep the extension responsive. */
export const MAX_FILE_BYTES = 2000000;

/** Options used for YAML.parseDocument function */
export const PARSE_DOCUMENT_OPTIONS = {
  keepSourceTokens: true,
  merge: true,
  // A compose file with a collection as a mapping key (e.g. `replicas:
  // {{ count }}` parsed in the plain docker-compose mode, where `{{` opens a
  // flow mapping) makes toJS() stringify that key and emit a Node process
  // warning on stderr. Nothing consumes yaml's own warnings — diagnostics
  // come from doc.errors and ajv — so keep them off the console.
  logLevel: "silent",
} as const;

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
export const COMPOSE_FILENAME_PATTERN =
  /^(?:docker-)?compose(?:[.-][\w.-]+)?\.yaml(?:\.j2)?$/i;

/** Language id of the Jinja-templated compose mode (see `template/jinja.ts`). */
export const JINJA_LANGUAGE_ID = "jinja-docker-compose";

/**
 * Glob equivalents of COMPOSE_FILENAME_PATTERN, used for the plain-`yaml`
 * document selector of the hover and completion providers. Keep in sync with
 * `filenamePatterns` in package.json (which cannot import this file).
 */
export const COMPOSE_FILE_GLOBS = ["compose", "docker-compose"].flatMap(
  (base) =>
    [`${base}.yaml`, `${base}.*.yaml`, `${base}-*.yaml`].map(
      (name) => `**/${name}`,
    ),
);

/**
 * The `.j2` flavour of COMPOSE_FILE_GLOBS: owned by the dedicated
 * `jinja-docker-compose` language (package.json filenamePatterns), whose
 * documents go through the Jinja substitution instead of plain parsing.
 * Derived from COMPOSE_FILE_GLOBS so the two lists cannot drift apart.
 */
export const COMPOSE_JINJA_FILE_GLOBS = COMPOSE_FILE_GLOBS.map(
  (glob) => `${glob}.j2`,
);

/**
 * `.yml` flavour of COMPOSE_FILENAME_PATTERN. Only honoured when the
 * `dockerComposeSyntax.includeYml` setting is on: `.yml` names are shared with
 * other tools (and claimed by other extensions), so they are opt-in.
 */
export const COMPOSE_YML_FILENAME_PATTERN =
  /^(?:docker-)?compose(?:[.-][\w.-]+)?\.yml$/i;

/** Glob equivalents of COMPOSE_YML_FILENAME_PATTERN (document selector). */
export const COMPOSE_YML_GLOBS = ["compose", "docker-compose"].flatMap((base) =>
  [`${base}.yml`, `${base}.*.yml`, `${base}-*.yml`].map((name) => `**/${name}`),
);

/**
 * ajv configuration shared by the bundled and downloaded schema compilations:
 * allErrors reports every violation, strict: false tolerates the spec's
 * informal keywords, allowUnionTypes accepts array "type" values.
 */
export const AJV_OPTIONS = {
  allErrors: true,
  strict: false,
  allowUnionTypes: true,
};

/** Default source the "Update Compose Schema" command downloads from. */
export const DEFAULT_SCHEMA_URL =
  "https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json";

# Changelog

All notable changes to this project will be documented in this file.

## [5.2]

### Added

- **Opt-in `.yml` support** (`dockerComposeSyntax.includeYml`, off by default): `compose*.yml` / `docker-compose*.yml` files whose language is **YAML** get validation, hover and completion, like their `.yaml` counterparts. The setting is applied live: toggling it revalidates the open documents and clears the diagnostics of those that no longer qualify. Highlighting still needs the language mode (see the README for the `files.associations` entry). The providers now re-check `isComposeDocument()` on every request, since a document selector is fixed at activation.
- **Warning on the obsolete `version:` key**: Docker Compose ignores the top-level `version` and prints a warning for it. The key is now underlined (struck through as deprecated) with a Warning-severity diagnostic; the file stays valid. Set `dockerComposeSyntax.warnObsoleteVersion` to `false` to silence it.

### Fixed

- **Validation no longer stops on files with many anchor references**: the `yaml` package's default alias budget (100) made `toJS()` throw as soon as one anchor was referenced about 100 times (e.g. `logging: *log` in 100 services); the exception escaped, so diagnostics froze on their previous state. The budget is now 10 000, an overrun is reported as a diagnostic, and `validateDocument` catches any unexpected failure, logs it and clears the stale diagnostics.
- **`!reset` and `!override` tags** (Compose merge tags) no longer produce false errors: `!override` is validated as the plain value, and `!reset` entries are ignored.
- **Empty or comment-only files** are no longer reported as "must be object".
- **Less noise on `oneOf` errors**: a bad `depends_on` condition used to yield three diagnostics ("must be array", the allowed values, "must match exactly one schema"); it now yields the one that matters. A value of the wrong type everywhere (`ports: 12`) still reports its type error.
- **Schema logging**: no more WARN "not valid JSON" at every activation when no schema was downloaded, and the messages ("Using the bundled schema", "Compiled … schema") are logged after the fact instead of before it.

### Changed

- **The extension is bundled with esbuild** (`npm run bundle` → `dist/bundle/extension.js`, now the `main` entry): `ajv` and `yaml` are inlined (≈ 570 kB) instead of shipping `node_modules` (several MB) in the `.vsix`, and the extension loads faster. `esbuild` runs through `npx` at a pinned version, `vsce` is called with `--no-dependencies`, and `.vscodeignore` excludes everything in `dist/` but the bundle. CI verifies the package content. `.vscode/launch.json` and `tasks.json` make `F5` build the bundle first.
- The test suites no longer depend on `chalk` (ESM-only since v5, it was loaded through `require()` and only worked on Node ≥ 20.19 / 22.12); a few lines of ANSI colouring replace it, honouring `NO_COLOR` / `FORCE_COLOR`. `package.json` and `package-lock.json` drop the dev dependency.
- The offline-npm helpers (`get-pkgs`, `install-offline`) moved to `scripts/offline-npm.sh`. They no longer depend on a hard-coded path in `package.json` (which was published inside the `.vsix`): the directory comes from `OFFLINE_DIR` (default `./.offline`, git-ignored and excluded from the package). To keep a previous location: `OFFLINE_DIR=/your/dir npm run get-pkgs`.

## [5.1]

### Added

- New test suite `src/test/completion.test.ts` exercising the real bundled schema (key/value suggestions, colon insertion, between-keys robustness, cache re-parse on edit).
- Regression tests for multibyte documents: YAML error positions with astral characters are verified to be UTF-16-correct, and the 2 MB skip guard is verified against real UTF-8 byte size.
- Tests for the review fixes: merge keys, URI-scheme filter, `.j2` skip with stale-diagnostic cleanup, enriched validation messages, hover title/types fixes and the schema compile fallback (78 checks across the four suites).
- Hover documentation for Compose keywords: hovering a key or value shows its description, type and allowed values, resolved live from the bundled compose-spec schema (including `$defs`/`$ref`/`oneOf` composition, pattern properties and `x-` extension keys).
- GitHub Actions workflows: CI (tests + packaging smoke on push/PR) and Release (on `v*` tags: tests, GitHub release with the packaged `.vsix`, and optional Marketplace publishing via the `VSCE_PAT` secret).

### Fixed

- **"Update Compose Schema" is resilient to proxy/VPN environments**: the download is retried once on transport-level failures (connection resets, unparseable responses — e.g. the `Parse Error: JS Exception` the VS Code extension host reports behind proxies or TLS-inspecting antivirus), the failure is logged with the error code, and the error message now explains that validation keeps using the bundled schema. Plain `http://` is supported for local mirrors only (`localhost`, `127.0.0.1`, `[::1]`; previously `https.get` was used unconditionally, which fails the TLS handshake against plain-HTTP servers); remote `http://` URLs and redirects from `https` to any other protocol are refused, since the schema is compiled as trusted code. A malformed redirect `Location` now produces an explicit error instead of a parser-level "Parse Error". The download shows a cancellable progress notification (cancelling aborts the in-flight request and reports an information message instead of an error), and timeouts carry the `ETIMEDOUT` code.
- **YAML merge keys**: documents are now parsed with `merge: true` for validation, hover and completion, so the common `x-common: &defaults` + `<<: *defaults` pattern no longer reports a false "must NOT have unevaluated properties: '<<'" error (Docker Compose itself accepts merge keys).
- **Jinja templates** (`*.yaml.j2`) are highlighted but no longer validated (they are not valid YAML); any diagnostics left over from before this change are dropped, and they are no longer listed in `yamlValidation`.
- **Read-only views are not validated**: only `file`, `untitled` and `vscode-remote` documents are checked, so git diff/merge views of compose files no longer get duplicate diagnostics.
- **Stale diagnostics are cleared** when validation is skipped for an oversize (>2 MB) document instead of leaving the previous errors in the Problems panel.
- **Hover AST cache** is now keyed by document URI with the version stored alongside the parsed doc, so invalidation on change/close actually works and entries are re-parsed after edits (previously, invalidation on change deleted the key of the *new* version, leaving the old entries in place).
- **Schema fallback**: if the cached (downloaded) schema fails to compile, it is discarded from `globalState`, the user is warned once and the bundled schema is used; if neither compiles, hover/completion no longer use a stale schema the validator has rejected.
- **Hover on a list item** (all-numeric path) no longer renders the title as the literal string "`undefined`".
- **`getNodeTypes`** now returns a flat type array and resolves `oneOf` branches' `$ref`s against the schema root, so boolean/value completions work for keys typed as `type: [boolean, string]` or via `$ref` branches.
- **Multi-line descriptions**: schema descriptions that span several lines now yield their "Options include:" allowed values for hover and completion (patterns use the `s` flag).
- **Clearer validation messages**: `additionalProperties`/`unevaluatedProperties` errors name the offending property (e.g. "must NOT have unevaluated properties: 'imag'") and `enum` errors list the allowed values.
- **File-name pattern tightened**: a separator (`.` or `-`) is now required after `compose`, so unrelated files like `composer.yaml` or `composes.yaml` are no longer matched (`compose.prod.yaml` and `docker-compose.override.yaml` still are). The rule is applied consistently to the language `filenamePatterns`, the `yamlValidation` globs, the hover/completion selector and the plain-`yaml` fallback; a test keeps `package.json` in sync with `COMPOSE_FILE_GLOBS`.
- **One broken value no longer cascades into bogus errors**: ajv discards the property evaluations of a failed `allOf` branch, so a single error inside a service (e.g. `logging:` with an empty value, which must be an object) used to report every sibling property of the same schema branch as a false "must NOT have unevaluated properties". Those are now suppressed while the specific error exists.
- **Diagnostics point at the key of an empty value**: `key:` with nothing after it is a zero-width YAML node; the error used to collapse to the document start (line 1) and now underlines the key itself.
- **`dockerComposeSyntax.schemaUrl` is machine-scoped**, so a cloned repository can no longer point the schema download (which ajv compiles as trusted code) at an arbitrary URL via workspace settings. The extension declares `untrustedWorkspaces.supported: true`, since no other setting needs restricting.

### Changed

- Simplified the review fixes: the schema is compiled once by `Update Compose Schema` (shared `compileSchema` helper) and the bundled schema is only read when needed; `buildHoverText` takes the schema root and source URL as parameters, so `tools/hover.ts` no longer reads the VS Code configuration; `describeAjvError` and `rangeForError` share an `extraPropertyOf` helper.
- Per-hover log line demoted from INFO to DEBUG, and DEBUG payloads (large `JSON.stringify` of schema nodes) are only built when DEBUG logging is actually enabled.
- `language-configuration.json` defines a `wordPattern` that includes `-`, so `x-` extension keys complete while typing them.
- `.vscodeignore` also excludes `.github/**`; the Release workflow's `contents: write` permission is scoped to the release job only (the marketplace-publish job gets read access).
- The large-file skip guard now measures real UTF-8 bytes (`Buffer.byteLength`) instead of UTF-16 code units, so the 2 MB limit is content-independent.
- Schema downloads are capped at 10 MB: the "Update Compose Schema" command aborts and reports an error instead of buffering an unbounded response.
- Hover/schema helpers reused by the completion provider are now exported: `resolveRef`, `branchesOf`, `getNodeDescription`, `getNodeTypes`, `getNodeAllowedValues` from `tools/hover.ts`, and `getYamlDoc` (the URI-keyed YAML AST cache) from `hoverProvider.ts`. Their logic is unchanged.
- Shared helpers moved to `src/tools/` (`constants.ts`, `hover.ts`, `logging.ts`); imports updated accordingly.
- Simplified the TypeScript sources without changing behavior: shared ajv options and JSON-schema parsing, extracted node-range / property-matching / allowed-values helpers, removed dead code from the completion provider, and a shared PASS/FAIL helper for the test suites (`src/test/support.ts`).

## [5.0]

### Added

- **Outline, breadcrumbs and "Go to Symbol"**: every mapping key becomes a document symbol (`services` -> each service name -> each service attribute), powering the Outline view, the breadcrumb bar and `Ctrl+Shift+O`. The outline is built from the YAML AST alone, so it works even when no schema could be loaded, and reuses the shared AST cache. Sequence items (e.g. every `- "8080:80"` port entry) are deliberately not listed.

## [5.2]

### Added

- **Opt-in `.yml` support** (`dockerComposeSyntax.includeYml`, off by default): `compose*.yml` / `docker-compose*.yml` files whose language is **YAML** get validation, hover and completion, like their `.yaml` counterparts. The setting is applied live: toggling it revalidates the open documents and clears the diagnostics of those that no longer qualify. Highlighting still needs the language mode (see the README for the `files.associations` entry). The providers now re-check `isComposeDocument()` on every request, since a document selector is fixed at activation.
- **Warning on the obsolete `version:` key**: Docker Compose ignores the top-level `version` and prints a warning for it. The key is now underlined (struck through as deprecated) with a Warning-severity diagnostic; the file stays valid. Set `dockerComposeSyntax.warnObsoleteVersion` to `false` to silence it.

### Fixed

- **Validation no longer stops on files with many anchor references**: the `yaml` package's default alias budget (100) made `toJS()` throw as soon as one anchor was referenced about 100 times (e.g. `logging: *log` in 100 services); the exception escaped, so diagnostics froze on their previous state. The budget is now 10 000, an overrun is reported as a diagnostic, and `validateDocument` catches any unexpected failure, logs it and clears the stale diagnostics.
- **`!reset` and `!override` tags** (Compose merge tags) no longer produce false errors: `!override` is validated as the plain value, and `!reset` entries are ignored.
- **Empty or comment-only files** are no longer reported as "must be object".
- **Less noise on `oneOf` errors**: a bad `depends_on` condition used to yield three diagnostics ("must be array", the allowed values, "must match exactly one schema"); it now yields the one that matters. A value of the wrong type everywhere (`ports: 12`) still reports its type error.
- **Schema logging**: no more WARN "not valid JSON" at every activation when no schema was downloaded, and the messages ("Using the bundled schema", "Compiled … schema") are logged after the fact instead of before it.

### Changed

- **The extension is bundled with esbuild** (`npm run bundle` → `dist/bundle/extension.js`, now the `main` entry): `ajv` and `yaml` are inlined (≈ 570 kB) instead of shipping `node_modules` (several MB) in the `.vsix`, and the extension loads faster. `esbuild` runs through `npx` at a pinned version, `vsce` is called with `--no-dependencies`, and `.vscodeignore` excludes everything in `dist/` but the bundle. CI verifies the package content. `.vscode/launch.json` and `tasks.json` make `F5` build the bundle first.
- The test suites no longer depend on `chalk` (ESM-only since v5, it was loaded through `require()` and only worked on Node ≥ 20.19 / 22.12); a few lines of ANSI colouring replace it, honouring `NO_COLOR` / `FORCE_COLOR`. `package.json` and `package-lock.json` drop the dev dependency.
- The offline-npm helpers (`get-pkgs`, `install-offline`) moved to `scripts/offline-npm.sh`. They no longer depend on a hard-coded path in `package.json` (which was published inside the `.vsix`): the directory comes from `OFFLINE_DIR` (default `./.offline`, git-ignored and excluded from the package). To keep a previous location: `OFFLINE_DIR=/your/dir npm run get-pkgs`.

## [5.1]

### Added

- New test suite `src/test/completion.test.ts` exercising the real bundled schema (key/value suggestions, colon insertion, between-keys robustness, cache re-parse on edit).
- Regression tests for multibyte documents: YAML error positions with astral characters are verified to be UTF-16-correct, and the 2 MB skip guard is verified against real UTF-8 byte size.
- Tests for the review fixes: merge keys, URI-scheme filter, `.j2` skip with stale-diagnostic cleanup, enriched validation messages, hover title/types fixes and the schema compile fallback (78 checks across the four suites).
- Hover documentation for Compose keywords: hovering a key or value shows its description, type and allowed values, resolved live from the bundled compose-spec schema (including `$defs`/`$ref`/`oneOf` composition, pattern properties and `x-` extension keys).
- GitHub Actions workflows: CI (tests + packaging smoke on push/PR) and Release (on `v*` tags: tests, GitHub release with the packaged `.vsix`, and optional Marketplace publishing via the `VSCE_PAT` secret).

### Fixed

- **"Update Compose Schema" is resilient to proxy/VPN environments**: the download is retried once on transport-level failures (connection resets, unparseable responses — e.g. the `Parse Error: JS Exception` the VS Code extension host reports behind proxies or TLS-inspecting antivirus), the failure is logged with the error code, and the error message now explains that validation keeps using the bundled schema. Plain `http://` is supported for local mirrors only (`localhost`, `127.0.0.1`, `[::1]`; previously `https.get` was used unconditionally, which fails the TLS handshake against plain-HTTP servers); remote `http://` URLs and redirects from `https` to any other protocol are refused, since the schema is compiled as trusted code. A malformed redirect `Location` now produces an explicit error instead of a parser-level "Parse Error". The download shows a cancellable progress notification (cancelling aborts the in-flight request and reports an information message instead of an error), and timeouts carry the `ETIMEDOUT` code.
- **YAML merge keys**: documents are now parsed with `merge: true` for validation, hover and completion, so the common `x-common: &defaults` + `<<: *defaults` pattern no longer reports a false "must NOT have unevaluated properties: '<<'" error (Docker Compose itself accepts merge keys).
- **Jinja templates** (`*.yaml.j2`) are highlighted but no longer validated (they are not valid YAML); any diagnostics left over from before this change are dropped, and they are no longer listed in `yamlValidation`.
- **Read-only views are not validated**: only `file`, `untitled` and `vscode-remote` documents are checked, so git diff/merge views of compose files no longer get duplicate diagnostics.
- **Stale diagnostics are cleared** when validation is skipped for an oversize (>2 MB) document instead of leaving the previous errors in the Problems panel.
- **Hover AST cache** is now keyed by document URI with the version stored alongside the parsed doc, so invalidation on change/close actually works and entries are re-parsed after edits (previously, invalidation on change deleted the key of the *new* version, leaving the old entries in place).
- **Schema fallback**: if the cached (downloaded) schema fails to compile, it is discarded from `globalState`, the user is warned once and the bundled schema is used; if neither compiles, hover/completion no longer use a stale schema the validator has rejected.
- **Hover on a list item** (all-numeric path) no longer renders the title as the literal string "`undefined`".
- **`getNodeTypes`** now returns a flat type array and resolves `oneOf` branches' `$ref`s against the schema root, so boolean/value completions work for keys typed as `type: [boolean, string]` or via `$ref` branches.
- **Multi-line descriptions**: schema descriptions that span several lines now yield their "Options include:" allowed values for hover and completion (patterns use the `s` flag).
- **Clearer validation messages**: `additionalProperties`/`unevaluatedProperties` errors name the offending property (e.g. "must NOT have unevaluated properties: 'imag'") and `enum` errors list the allowed values.
- **File-name pattern tightened**: a separator (`.` or `-`) is now required after `compose`, so unrelated files like `composer.yaml` or `composes.yaml` are no longer matched (`compose.prod.yaml` and `docker-compose.override.yaml` still are). The rule is applied consistently to the language `filenamePatterns`, the `yamlValidation` globs, the hover/completion selector and the plain-`yaml` fallback; a test keeps `package.json` in sync with `COMPOSE_FILE_GLOBS`.
- **One broken value no longer cascades into bogus errors**: ajv discards the property evaluations of a failed `allOf` branch, so a single error inside a service (e.g. `logging:` with an empty value, which must be an object) used to report every sibling property of the same schema branch as a false "must NOT have unevaluated properties". Those are now suppressed while the specific error exists.
- **Diagnostics point at the key of an empty value**: `key:` with nothing after it is a zero-width YAML node; the error used to collapse to the document start (line 1) and now underlines the key itself.
- **`dockerComposeSyntax.schemaUrl` is machine-scoped**, so a cloned repository can no longer point the schema download (which ajv compiles as trusted code) at an arbitrary URL via workspace settings. The extension declares `untrustedWorkspaces.supported: true`, since no other setting needs restricting.

### Changed

- Simplified the review fixes: the schema is compiled once by `Update Compose Schema` (shared `compileSchema` helper) and the bundled schema is only read when needed; `buildHoverText` takes the schema root and source URL as parameters, so `tools/hover.ts` no longer reads the VS Code configuration; `describeAjvError` and `rangeForError` share an `extraPropertyOf` helper.
- Per-hover log line demoted from INFO to DEBUG, and DEBUG payloads (large `JSON.stringify` of schema nodes) are only built when DEBUG logging is actually enabled.
- `language-configuration.json` defines a `wordPattern` that includes `-`, so `x-` extension keys complete while typing them.
- `.vscodeignore` also excludes `.github/**`; the Release workflow's `contents: write` permission is scoped to the release job only (the marketplace-publish job gets read access).
- The large-file skip guard now measures real UTF-8 bytes (`Buffer.byteLength`) instead of UTF-16 code units, so the 2 MB limit is content-independent.
- Schema downloads are capped at 10 MB: the "Update Compose Schema" command aborts and reports an error instead of buffering an unbounded response.
- Hover/schema helpers reused by the completion provider are now exported: `resolveRef`, `branchesOf`, `getNodeDescription`, `getNodeTypes`, `getNodeAllowedValues` from `tools/hover.ts`, and `getYamlDoc` (the URI-keyed YAML AST cache) from `hoverProvider.ts`. Their logic is unchanged.
- Shared helpers moved to `src/tools/` (`constants.ts`, `hover.ts`, `logging.ts`); imports updated accordingly.
- Simplified the TypeScript sources without changing behavior: shared ajv options and JSON-schema parsing, extracted node-range / property-matching / allowed-values helpers, removed dead code from the completion provider, and a shared PASS/FAIL helper for the test suites (`src/test/support.ts`).

## [5.0]

### Added

- Schema-driven autocomplete for compose files, powered by the same bundled compose-spec schema used for validation and hover:
  - **Key suggestions** — while typing at a mapping position, the keys allowed at that level are offered (top-level keys, service attributes, `depends_on` sub-keys, …), each with the official description and expected types from the schema. Literal `patternProperties` such as `x-` extension keys are suggested too. Accepting a suggestion inserts `key: ` including the colon.
  - **Value suggestions** — after a key's `:` (trigger characters `:` and `"`), the values the schema allows are offered: enums such as `restart` (`always`, `on-failure`, …) and `condition` (`service_started`, `service_healthy`, `service_completed_successfully`), plus `true`/`false` for boolean keys.
  - Suggestions keep working while a key is being typed between other keys: the broken intermediate YAML parse (the partial word merges with the following lines) degrades to the nearest enclosing mapping instead of suppressing all suggestions.
- New test suite `src/test/completion.test.ts` (18 checks) exercising the real bundled schema.
- Regression tests for multibyte documents: YAML error positions with astral characters are verified to be UTF-16-correct, and the 2 MB skip guard is verified against real UTF-8 byte size (extension.test now 21 checks).

### Changed

- The large-file skip guard now measures real UTF-8 bytes (`Buffer.byteLength`) instead of UTF-16 code units, so the 2 MB limit is content-independent.
- Schema downloads are capped at 10 MB: the "Update Compose Schema" command aborts and reports an error instead of buffering an unbounded response.

- Hover/schema helpers reused by the completion provider are now exported: `resolveRef`, `branchesOf`, `getNodeDescription`, `getNodeTypes`, `getNodeAllowedValues` from `hover.ts`, and `getYamlDoc` (the version-keyed YAML AST cache) from `hoverProvider.ts`. Their logic is unchanged.
- Shared helpers moved to `src/tools/` (`constants.ts`, `hover.ts`, `logging.ts`); imports updated accordingly.
- Removed dead code from the completion provider: an unused completion selector function, an unused function parameter, an unreachable guard and a duplicated object check.

## [0.4.0]

### Changed

- `extension.ts` split into focused sub-modules: `constants.ts` (shared values), `logging.ts` (output channel), `schema.ts` (validator lifecycle and the Update Compose Schema command), `validation.ts` (document recognition and diagnostics) and `hoverProvider.ts` (hover provider and AST cache). `extension.ts` now only wires them together; behavior is unchanged.

## [0.3.4]

### Changed

- Simplified the TypeScript sources without changing behavior: shared ajv options and JSON-schema parsing in `extension.ts`, extracted node-range / property-matching / allowed-values helpers in `hover.ts`, and a shared PASS/FAIL helper for the three test suites (`src/test/support.ts`).
- Rewritten in TypeScript following the standard VS Code extension architecture: sources in `src/` compiled to `dist/` with `tsc` (strict mode), `main` now points to `./dist/extension.js`, packaging compiles via `vscode:prepublish`. Runtime behavior, dependencies and grammar contributions are unchanged.

## [0.3.3]

### Changed

- Rewritten in TypeScript following the standard VS Code extension architecture: sources in `src/` compiled to `dist/` with `tsc` (strict mode), `main` now points to `./dist/extension.js`, packaging compiles via `vscode:prepublish`. Runtime behavior, dependencies and grammar contributions are unchanged.

## [0.3.2]

### Fixed

- Injection scopes renamed to standard TextMate prefixes (`support.type`, `entity.name.function`, `entity.other.attribute-name`, `constant.language`, `variable.other`, each suffixed `.docker-compose`). Themes match scopes by prefix, so the previous fully custom names (`top.keys.*`, `element.keys.*`, ...) matched no theme rule and the Compose highlighting rendered in the default color in every existing theme.
- Removed a redundant `{1}` quantifier in the `compose-element-keys` pattern (no-op).
- Added grammar tests for the second-layer element scope: service/network/volume names, attribute-vs-element include-order precedence at 2-space indentation, and no element scope at deeper indentation.
- Schema validation now also runs when the file is associated with the plain `yaml` language (by another extension or `files.associations`) as long as its file name matches the compose file patterns, so validation is no longer lost to language-id conflicts.
- Added an output channel (`Docker Compose Syntax: Show Output Log`) logging activation, loaded schema version and every validation pass, plus a 2 MB size guard for very large files.


### Added

- Hover documentation for Compose keywords: hovering a key or value shows its description, type and allowed values, resolved live from the bundled compose-spec schema (including `$defs`/`$ref`/`oneOf` composition, pattern properties and `x-` extension keys).
- GitHub Actions workflows: CI (tests + packaging smoke on push/PR) and Release (on `v*` tags: tests, GitHub release with the packaged `.vsix`, and optional Marketplace publishing via the `VSCE_PAT` secret).


## [0.3.1]

### Added

- Injection grammar rule for second-layer element keys (`compose-element-keys`): the names under top-level sections (services, networks, volumes, ...) are highlighted separately from property keys, with known attribute keys taking precedence.

## [0.3.0]

### Added

- Hover documentation for Compose keywords, resolved from the bundled compose-spec schema.

## [0.2.0]

### Added

- Schema validation of compose files against the official compose-spec JSON schema (draft 2020-12) with `ajv`, reported as editor diagnostics.
- Bundled schema copy and the `Docker Compose Syntax: Update Compose Schema` command with the configurable `dockerComposeSyntax.schemaUrl` setting.
- `contributes.yamlValidation` entry so plain-`yaml`-associated compose files validate with the same schema.
- Test suite (`npm test`) covering the validator and the TextMate grammars.

## [0.1.0] - 2025-01-01

### Added

- `docker-compose` language id for `compose*.yaml` and `docker-compose*.yaml` files.
- Bundled YAML base grammar (`source.docker-compose`) forked from VS Code's YAML grammar.
- Injection grammar highlighting Compose top-level keys, property keys, enum values and `${VAR}` interpolation.
- Language configuration: `#` comments, bracket matching, auto-closing pairs, folding, 2-space indentation defaults.
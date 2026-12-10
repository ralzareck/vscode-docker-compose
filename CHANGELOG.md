# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added

- **Outline, breadcrumbs and "Go to Symbol"**: every mapping key becomes a document symbol (`services` -> each service name -> each service attribute), powering the Outline view, the breadcrumb bar and `Ctrl+Shift+O`. The outline is built from the YAML AST alone, so it works even when no schema could be loaded, and reuses the shared AST cache. Sequence items (e.g. every `- "8080:80"` port entry) are deliberately not listed.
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
- `extension.ts` split into focused sub-modules: `constants.ts` (shared values), `logging.ts` (output channel), `schema.ts` (validator lifecycle and the Update Compose Schema command), `validation.ts` (document recognition and diagnostics) and `hoverProvider.ts` (hover provider and AST cache). `extension.ts` now only wires them together; behavior is unchanged.

### Changed

- Simplified the TypeScript sources without changing behavior: shared ajv options and JSON-schema parsing in `extension.ts`, extracted node-range / property-matching / allowed-values helpers in `hover.ts`, and a shared PASS/FAIL helper for the three test suites (`src/test/support.ts`).
- Rewritten in TypeScript following the standard VS Code extension architecture: sources in `src/` compiled to `dist/` with `tsc` (strict mode), `main` now points to `./dist/extension.js`, packaging compiles via `vscode:prepublish`. Runtime behavior, dependencies and grammar contributions are unchanged.

### Fixed

- Injection scopes renamed to standard TextMate prefixes (`support.type`, `entity.name.function`, `entity.other.attribute-name`, `constant.language`, `variable.other`, each suffixed `.docker-compose`). Themes match scopes by prefix, so the previous fully custom names (`top.keys.*`, `element.keys.*`, ...) matched no theme rule and the Compose highlighting rendered in the default color in every existing theme.
- Removed a redundant `{1}` quantifier in the `compose-element-keys` pattern (no-op).
- Added grammar tests for the second-layer element scope: service/network/volume names, attribute-vs-element include-order precedence at 2-space indentation, and no element scope at deeper indentation.

### Added

- Hover documentation for Compose keywords: hovering a key or value shows its description, type and allowed values, resolved live from the bundled compose-spec schema (including `$defs`/`$ref`/`oneOf` composition, pattern properties and `x-` extension keys).

### Fixed

- Schema validation now also runs when the file is associated with the plain `yaml` language (by another extension or `files.associations`) as long as its file name matches the compose file patterns, so validation is no longer lost to language-id conflicts.
- Added an output channel (`Docker Compose Syntax: Show Output Log`) logging activation, loaded schema version and every validation pass, plus a 2 MB size guard for very large files.

### Added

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

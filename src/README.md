# Source code — `src/`

This folder holds the extension's implementation. The user-facing documentation lives in the repository [README](../README.md); this document covers the architecture and structure of the source code. The test suite is documented in [test/README.md](../test/README.md).

## Architecture

The extension follows a three-layer design with a strict dependency direction — `extension.ts` → (`schema/` + `features/`) → `lib/`:

```
extension.ts (composition root)
├── schema/        schema lifecycle: parse, cache, validate, download, viewer
├── features/      VS Code-facing providers (one folder per feature)
└── lib/           pure logic and infrastructure (no feature knowledge)
```

- **`lib/` is pure**: it contains the YAML AST walking, schema resolution, error handling, download, logging and settings access. Nothing in `lib/` knows about features; most modules avoid `vscode` entirely (the exceptions are thin: `config.ts`, `documentSelector.ts`, `download.ts`, `yaml/yamlAst.ts`, `yaml/yamlDocs.ts` and the logger, which need the API surface for documents, ranges, channels and settings).
- **`features/` are VS Code providers**: each folder implements one `vscode.*Provider` interface and delegates the heavy lifting to `lib/`.
- **`schema/` owns the schema lifecycle**: parse, hold, compile with ajv, cache, download and present. `SchemaProvider` orchestrates the classes in this folder.
- **`extension.ts` is the composition root**: it resolves the singletons, injects `SchemaProvider` into the feature providers, registers everything on a shared document selector and wires `context.subscriptions`. It contains no logic beyond event plumbing: open/change/close re-validate, and `onDidChangeActiveTextEditor` re-validates the focused document and reports it to the status bar (whose items are visible only while a compose file is active). Language-mode switches need no dedicated event: VS Code delivers a languageId change as close + open on the extension host (`$acceptModelLanguageChanged`), which the two existing handlers already cover; the focus hook is defense in depth.

## Structure

```
src/
├── extension.ts                   # entry point: composition root — resolves singletons,
│                                  # injects the SchemaProvider, wires everything together
├── extensionConflicts.ts          # detects conflicting extensions (Docker, vscode-yaml, ...)
├── schema/                        # schema lifecycle
│   ├── schemaCache.ts             # SchemaCache: downloaded schema persisted in globalState
│   ├── schemaUtils.ts             # parseSchema / readBundledSchema stateless schema-text helpers
│   ├── validator.ts               # ValidatorService: Ajv2020 compilation + active validator
│   ├── schemaProvider.ts          # SchemaProvider: lifecycle orchestration
│   │                              #   + "Update Compose Schema" command + auto-update
│   └── schemaViewer.ts            # SchemaViewer: read-only compose-schema:// content provider
├── features/                      # VS Code-facing feature providers
│   ├── codeaction/                # quick fixes (remove the obsolete `version:` key,
│   │                              #   rename near-miss unknown properties)
│   ├── completion/                # schema-driven IntelliSense (provider, constants, utils)
│   ├── definition/                # definition & references for YAML anchors/aliases
│   │                              #   + cross-references (depends_on, networks, ...)
│   ├── diagnostic/                # compose-file recognition + schema diagnostics
│   ├── hover/                     # hover documentation (provider + Markdown rendering)
│   ├── folding/                   # folding ranges for block mappings/sequences
│   ├── rename/                    # rename for compose cross-references (F2 on a
│   │                              #   name updates its definition + references)
│   ├── statusbar/                 # active-schema status bar items (update + viewer),
│   │                              #   scoped to the active compose editor
│   └── symbol/                    # document symbols for Outline/breadcrumbs
└── lib/                           # shared logic and infrastructure
    ├── compose/                   # composeRefs.ts: service/network/volume/config/secret
    │                              #   cross-references (collection, cursor lookup,
    │                              #   resolution, definition lookup, name offsets)
    ├── config.ts                  # `dockerComposeSyntax.*` settings access (getConfig),
    │                              #   compose-file recognition (isComposeDocument), size limit
    ├── constants.ts               # shared values: file-name patterns, globs, limits, ajv options
    ├── documentSelector.ts        # composeSelector(): document selector shared by the providers
    ├── download.ts                # schema download over HTTP(S): URL policy, retry, cancellation
    ├── editDistance.ts            # Levenshtein distance + closestMatch() for "did you mean" fixes
    ├── nodeLookup.ts              # description / type / allowed values of a schema node
    ├── schemaLookup.ts            # resolves a document path inside the schema ($ref, allOf/oneOf)
    ├── errors/                    # ajvErrors.ts (filter/describe ajv errors), downloadErrors.ts
    │                              #   (download error taxonomy), describeError.ts (caught errors)
    ├── logger/                    # LogOutputChannel-based logging (provider, levels, types)
    ├── template/                  # jinja.ts: inline Jinja tokens ({{ }}, {% %}, {# #}) scanned
    │                              #   and substituted with same-length placeholders;
    │                              #   interpolation.ts: compose ${VAR} spans (incl. $$ escape)
    │                              #   treated the same way; prepare.ts: per-document entry
    │                              #   point combining both (spans merged, original coords)
    └── yaml/                      # yamlAst.ts (node/range helpers), yamlDocs.ts (per-document
                                   #   AST cache), yamlPath.ts (key path / node under the
                                   #   cursor), yamlAnchors.ts (anchors & aliases),
                                   #   yamlTags.ts (merge tag documentation),
                                   #   multiDocument.ts (second-document detection)
```

## Key classes and flows

### Schema lifecycle (`schema/`)

- **`SchemaProvider`** (singleton, also a `create()` factory for tests) owns the flow and the state: read the bundled schema → parse (`parseSchema`) → compile (`ValidatorService`) → hold the active schema object, exposed through `getSchema()`. On activation it also restores a previously downloaded schema, and (opt-in, `autoUpdateDays`) refreshes a stale download in the background.
- **`schemaUtils.ts`** holds the stateless text functions: `parseSchema()` validates the JSON shape, `readBundledSchema()` loads the shipped copy. A broken cached schema falls back to the bundled one.
- **`SchemaCache`** persists the downloaded schema text and its timestamp in `context.globalState` (keys in `lib/constants.ts`).
- **`ValidatorService`** wraps the ajv `Ajv2020` compiler; a failed compile surfaces an error message and keeps the previous validator.
- **`SchemaViewer`** is a `TextDocumentContentProvider` for the `compose-schema:` scheme. It holds the schema and fires `onDidChange` on `setSchema()`, so an open viewer refreshes in place when the schema updates.

### Validation flow (`features/diagnostic/` + `lib/`)

`validateText` runs the pipeline on every relevant document change:

1. **Multi-document guard** — before any parsing, `secondDocumentOffset()` (`lib/yaml/multiDocument.ts`) scans the text for a second YAML document (a column-0 `---` after content, or content after a `...` terminator — the state machine ignores indented markers, comments and directives, so a `---` inside a block scalar cannot false-trigger). `docker compose` rejects such files, while `parseDocument()` would silently validate only the first document; the guard reports one error on the second document's marker and stops the pipeline.
2. **Parse** — every relevant document goes through `substituteDocumentTemplates()` (`lib/template/prepare.ts`), which combines two span sources before parsing. Jinja tokens (`{{ }}`, `{% %}`, `{# #}`) are substituted only in the dedicated `jinja-docker-compose` language mode (`.yaml.j2` files, or any file the user switches to that mode): they are replaced with same-length placeholders (numeric `0…01`, or blanked lines for stand-alone statements), so a templated file still parses — in plain compose mode `{{ ... }}` stays a syntax error, as `docker compose` would reject it. Compose **variable interpolation** (`${VAR}`, including `${VAR:-default}`-style modifiers) is substituted in **all** modes, the way `docker compose` does it before validation: the scanner skips the `$$` escape entirely and leaves bare `$VAR` alone, and each `${…}` span becomes a numeric placeholder of the same length (an empty `${}` is left for the schema to reject). All placeholders keep every offset an original coordinate, and both span kinds are merged into one sorted list. `YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS)` then runs on the (possibly substituted) text — `keepSourceTokens: true`, `merge: true` (resolves merge keys the way Compose does) and `logLevel: "silent"` (yaml's own warnings are not consumed — diagnostics come from `doc.errors` and ajv — and a collection mapping key like the `{{ count }}` of a plain-mode templated file would otherwise emit a Node process warning when `toJS()` stringifies it). Parse errors become `Invalid YAML` diagnostics and stop the pipeline, unless they point inside a template span. The `YamlDocCache` substitutes identically, so hover/completion/symbols work on templated files too (`getTemplateSpans()` exposes the spans).
   *Note: the validator parses independently of the shared `YamlDocCache` — it mutates the AST in step 3 and must not poison the cache that hover/completion read.*
3. **Obsolete `version:` warning** (setting-gated).
4. **`stripComposeTags`** — Compose's custom tags, unknown to the YAML core schema, are neutralized in place: `!override` keeps the plain value, `!reset` removes the entry.
5. **`toJS({ maxAliasCount: MAX_ALIAS_COUNT })`** — the alias budget is raised because real compose files share service blocks through anchors and the default of 100 is too low.
6. **ajv validation** — errors are filtered (`filterAjvErrors`: drops the `oneOf` parent noise and the false `unevaluatedProperties` cascade for siblings of a genuinely broken property) and described (`describeAjvError`: names the offending property for `additionalProperties`, lists enum values).
7. **Ranges** — the JSON Pointer `instancePath` is walked to the exact node (`lib/yaml/yamlAst.ts`), so the squiggle underlines the key (not the value) where appropriate. Diagnostics whose range overlaps a template span are dropped: typed fields the numeric placeholder cannot satisfy (booleans, enums, pattern-bound strings) would otherwise be false positives on templated files.

### Hover and completion (`features/hover/`, `features/completion/` + `lib/`)

Both providers resolve the cursor position the same way:

- `getYamlDoc()` (`lib/yaml/yamlDocs.ts`) returns the per-document AST from a version-keyed cache — hover and completion fire on every cursor move, so each open document is parsed once per version.
- `pathAtOffset()` (`lib/yaml/yamlPath.ts`) walks the AST down to the node under the cursor and returns the key path (`['services', 'web', 'ports', 0]`).
- `lookupSchemaPath()` (`lib/schemaLookup.ts`) resolves that path inside the schema: `$ref` following, `allOf`/`oneOf`/`anyOf` expansion, `properties` → `patternProperties` → `additionalProperties` matching, array `items` for numeric segments.
- Hover renders the node with `buildHoverText` (`features/hover/hoverUtils.ts`) from the extractors in `lib/nodeLookup.ts` (description trimmed of the "Options include:" suffix, types, allowed values); completion builds key/value suggestions from the same extractors.

### Anchor navigation (`features/definition/` + `lib/yaml/yamlAnchors.ts`)

`collectAnchors()` / `collectAliasUses()` walk the AST (aliases survive `merge: true`, including under `<<`). The definition provider maps an alias under the cursor to its anchor node and locates the `&anchor` token in the raw text — it sits *outside* the anchored node's range. The references provider lists every alias use with a matching name.

Empirical facts about the `yaml` package that the implementation relies on (verified, and pinned by tests):

- alias nodes cover the full `*name` token in `range` and carry `.source` (the name without `*`);
- the `&name` anchor token is outside the anchored node's range — it is located in the raw text;
- tag tokens (`!override`, `!reset`) sit in the key→value gap, outside the value node's range — `nodeAtOffset()` treats that gap as the value node so the tags are hover-reachable;
- a merge-key pair keeps its alias value; the key is a scalar with `source === "<<"`.

## Grammar implementation (`../syntaxes/`)

- `external/yaml.tmLanguage.json` — a bundled fork of VS Code's YAML grammar under the scope name `source.docker-compose` (all scopes renamed with the `.docker-compose` suffix, so plain YAML files are unaffected).
- `external/jinja.tmLanguage.json` — the [Better Jinja](https://github.com/samuelcolvin/jinjahtml-vscode) grammar (with integer literals added) under the scope name `source.dc-jinja-embedding`. It is bound to a dummy language id of the same name (never matching any file) so VS Code loads it; its `#expression` and `#comments` rules are then `include`d by the injection below, so Jinja highlighting does not depend on the Jinja extension being installed. Side effect: the dummy id shows up in the language-mode picker.
- `docker-compose/docker-compose.tmLanguage.json` — an **injection grammar** with the selector `L:source.docker-compose, L:source.jinja-docker-compose` that highlights the Compose-specific layers on top of the YAML base, in both language modes.
- `docker-compose/jinja-docker-compose.tmLanguage.json` — a thin **wrapper grammar** for the Jinja language: root scope `source.jinja-docker-compose` whose only pattern `include`s `source.docker-compose`. The separate root scope is what makes the two language modes distinguishable to injections — an external `include` splices in the patterns without pushing `source.docker-compose` onto the token scope stack, so the Jinja injection below can target `source.jinja-docker-compose` and never leak into plain compose files.
- `docker-compose/jinja-template.tmLanguage.json` — an **injection grammar** into `source.jinja-docker-compose` that highlights Jinja tokens in the Jinja language mode only:

| Content                | Example                       | Scope                                                                        |
| ---------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| Jinja expression       | `{{ version }}`               | `meta.template.expression.jinja` / `variable.other.jinja`                    |
| Jinja statement        | `{% if %}`, `{% endif %}`     | `meta.template.statement.jinja` / `keyword.control.jinja`                    |
| Jinja comment          | `{# not rendered #}`          | `comment.block.jinja`                                                        |
| Delimiters             | `{{`, `}}`, `{%`, `%}`, `{#`, `#}` | `punctuation.section.embedded.begin.jinja` / `punctuation.section.embedded.end.jinja` / `punctuation.definition.comment.jinja` |
| Inside expressions     | `builder \| default("ci")`, `workers + 2` | `variable.other.jinja`, `punctuation.other.jinja`, `keyword.operator.*.jinja`, `constant.numeric.integer.jinja`, `string.quoted.*.jinja` |

What the injection highlights:

| Content                | Example                                                                           | Scope                                          |
| ---------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| Top-level keys         | `services`, `networks`, `volumes`, `configs`, `secrets`, `name`, `include`, `x-*` | `keyword.control.docker-compose`               |
| Second-level elements  | names under a top-level key                                                       | `entity.name.type.docker-compose`              |
| Property keys          | `image`, `ports`, `environment`, `depends_on`, ...                                | `entity.name.function.docker-compose`          |
| Well-known enum values | `restart: always`, `condition: service_healthy`                                   | `constant.character.set.regexp.docker-compose` |
| Variable interpolation | `${VAR:-default}`, `$HOME`                                                        | `variable.other.docker-compose`                |

The injection scopes all start with a **standard TextMate scope prefix** (`support.type`, `entity.name.function`, ...). Themes match scopes by prefix, so the tokens pick up colors from every theme; a fully custom scope name like `top.keys.docker-compose` would fall through every theme rule. The second-layer (element names) matching works by fixed indentation (two spaces or a tab, the Compose convention) — a TextMate grammar cannot track arbitrary nesting, so 4-space-indented element keys are not fully highlighted.

## Error handling and logging

- `lib/errors/describeError.ts` — one human-readable line for any caught value.
- `lib/errors/ajvErrors.ts` — pure ajv post-processing (see the validation flow above).
- `lib/errors/downloadErrors.ts` — the download error taxonomy (transport vs policy vs cancellation) used to build the explanatory message in `SchemaProvider.updateSchema()`.
- `lib/logger/logProvider.ts` — `Logger`, a leveled logger over a `vscode.LogOutputChannel`. `getInstance()` is side-effect-free, so feature modules can grab it at import time; the channel is created lazily on first use (activation or the first log). The minimum level is cached from `dockerComposeSyntax.logLevel` and refreshed by `setLevelFromConfig()`, which `extension.ts` calls at activation and whenever the setting changes — messages are judged against the cached level on every call. With `logLevel: OFF` no channel exists at all.

## Downloading (`lib/download.ts`)

`fetchJson()` enforces a strict URL policy: `https` always, plain `http` only from the local machine (`localhost`, `127.0.0.1`, `[::1]` — useful for mirrors), no protocol downgrades on redirects (up to 3 are followed). Transport-level failures are retried once; user cancellation aborts in-flight requests and is never retried. Size is capped at `MAX_DOWNLOAD_BYTES`.

## Settings access (`lib/config.ts`)

Every setting read goes through `getConfig()` so the `dockerComposeSyntax` section name lives in one place. `recognizeComposeDocument()` implements recognition in one pass (the `docker-compose` or `jinja-docker-compose` language id, or file-name patterns with the opt-in `includeYml`) and returns the validation mode (`plain` vs `jinja`) plus the reason for logging; `isComposeDocument()`/`isJinjaComposeDocument()` are thin wrappers over it; `isTooLarge()` enforces the 2 MB parse limit in UTF-8 bytes.

## Bundling

The runtime dependencies (`ajv`, `yaml`) are bundled into `dist/extension.cjs` by esbuild (`npm run bundle`, wired through `vscode:prepublish`), with the `@src` path alias resolved at bundle time — so the `.vsix` ships no `node_modules`. Tests and `tsc` run directly on the TypeScript sources using the same alias via `tsconfig.json` / `vitest.config.mts`.
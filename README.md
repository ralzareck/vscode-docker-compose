# Docker Compose Syntax

Syntax highlighting, schema validation, hover documentation and autocomplete for Docker Compose files (`compose.yaml`, `docker-compose.yaml` and their prefixed variants such as `docker-compose.override.yaml`).

The highlighting works the same way the [Ansible extension](https://marketplace.visualstudio.com/items?itemName=redhat.ansible) does it:

- Matched files are given a dedicated `docker-compose` language id.
- The base grammar is a bundled fork of VS Code's YAML grammar under the scope name `source.docker-compose` (all scopes are renamed `.docker-compose` so plain YAML files are unaffected).
- A TextMate **injection grammar** is injected into `source.docker-compose` to highlight Compose-specific keywords on top of the YAML syntax.

## What gets highlighted

| Content                                                                      | Example                                                                           | Scope                                          |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| Top-level keys                                                               | `services`, `networks`, `volumes`, `configs`, `secrets`, `name`, `include`, `x-*` | `keyword.control.docker-compose`               |
| Second-level elements                                                        | Names associated to elements of top-level keys                                    | `entity.name.type.docker-compose`              |
| Property keys (services, build, deploy, healthcheck, networks, volumes, ...) | `image`, `build`, `ports`, `environment`, `depends_on`, `context`, `target`, ...  | `entity.name.function.docker-compose`          |
| Well-known enum values                                                       | `restart: always`, `condition: service_healthy`                                   | `constant.character.set.regexp.docker-compose` |
| Variable interpolation                                                       | `${VAR:-default}`, `$HOME`                                                        | `variable.other.docker-compose`                |

The injection scopes all start with a **standard TextMate scope prefix** (`support.type`, `entity.name.function`, `entity.other.attribute-name`, `constant.language`, `variable.other`). This is what makes the tokens pick up colors from existing themes: themes match scopes by prefix, so a fully custom scope name like `top.keys.docker-compose` would fall through every theme rule and render in the default foreground color. To re-color each layer, target the standard prefixes (optionally with the `.docker-compose` suffix) in `editor.tokenColorCustomizations`:

```json
{
  "editor.tokenColorCustomizations": {
    "textMateRules": [
      { "scope": "keyword.control.docker-compose", "settings": { "foreground": "#4EC9B0" } },
      { "scope": "entity.name.type.docker-compose", "settings": { "foreground": "#DCDCAA" } },
      { "scope": "entity.name.function.docker-compose", "settings": { "foreground": "#9CDCFE" } },
      { "scope": "constant.character.set.regexp.docker-compose", "settings": { "foreground": "#569CD6" } },
      { "scope": "variable.other.docker-compose", "settings": { "foreground": "#C586C0" } }
    ]
  }
}
```

Everything else (strings, comments, numbers, booleans, anchors, tags) is highlighted by the embedded YAML grammar.

## Schema validation

The extension validates compose files against the official [compose-spec JSON schema](https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json):

- The schema (JSON Schema draft 2020-12) is compiled with `ajv` and checked on open and on every change.
- Errors are reported as editor diagnostics, underlining the offending key or value. Unknown-property errors name the offending key; enum errors list the allowed values.
- YAML syntax errors are reported first and stop schema validation until fixed.
- YAML merge keys (`<<: *anchor`) are resolved before validation, so anchored `x-` extension blocks are validated as if merged (like Docker Compose does).
- The obsolete top-level `version:` key gets a Warning (Docker Compose ignores it); disable it with `dockerComposeSyntax.warnObsoleteVersion`. A quick fix (light-bulb / "Quick Fix" menu) removes the whole line for you.
- **Hover** documentation comes from the same schema: the key path under the cursor is resolved through `$ref` / `oneOf` and rendered with the official description, type and allowed values. Hovering a Compose merge tag (`!override`, `!reset`) explains how the value behaves when anchors are merged.
- **Navigation for YAML anchors**: Go to Definition on a `*anchor` alias (including `<<: *anchor`) jumps to the `&anchor` definition, and Find All References on an anchor lists every alias use — real compose files share service config through anchors, and Compose itself offers no navigation for them.
- Only real documents are validated (`file`, `untitled`, `vscode-remote`): read-only views such as git diffs are skipped, and files larger than 2 MB are skipped with their previous diagnostics cleared.
- Jinja templates (`*.yaml.j2`) are highlighted but **not** validated: template syntax (`{% if %}`, `{{ var }}`) is not valid YAML, so every real template would be covered in errors.
- A bundled copy of the schema is used offline; the command **Docker Compose Syntax: Update Compose Schema** downloads a fresh copy from `dockerComposeSyntax.schemaUrl` and caches it. The URL is a machine-scoped setting (user or remote settings only, never workspace settings), and if a cached schema fails to compile the bundled one is used as fallback. The status bar shows which copy is active (bundled or downloaded); clicking it runs the update command, and the item next to it opens a read-only view of the active schema content (always in sync: it refreshes when the schema is updated). With `dockerComposeSyntax.autoUpdateDays`, a downloaded schema older than that many days is refreshed automatically at activation (a brief status bar notice confirms it when the schema viewer is open).

## Known trade-offs

- `.yml` files (`docker-compose.yml`, `compose.yml`, ...) are **not** claimed by default, because `.yml` names are shared with other tools and claimed by other extensions. If your compose files use `.yml` and their language is *YAML*, set `dockerComposeSyntax.includeYml` to `true` to get validation, hover and completion. For Compose highlighting as well, give them the language mode explicitly:
  ```json
  {
    "files.associations": {
      "compose*.yml": "docker-compose",
      "docker-compose*.yml": "docker-compose"
    }
  }
  ```
  (With that association the language id alone is enough: `includeYml` is not needed.) If the Docker extension (`ms-azuretools.vscode-docker`) is installed, it already owns `docker-compose.yml` with its own language and diagnostics.
- Compose files get the `docker-compose` language id, so `redhat.vscode-yaml` (whose document selector only matches the `yaml` language) will not validate them directly. This is the same trade-off as the Ansible extension — which is why this extension ships its own validator. A `contributes.yamlValidation` entry is also included, so if you associate compose files with the plain `yaml` language via `files.associations`, `redhat.vscode-yaml` will validate them with the same bundled schema (but the keyword highlighting is lost in that case):
  ```json
  {
    "files.associations": {
      "compose*.yml": "yaml",
      "docker-compose*.yml": "yaml"
    }
  }
  ```
  Note: in that configuration both extensions may report the same errors, since the `contributes.yamlValidation` entry is active for plain-`yaml` compose files.
- The injection grammar finds attribute keys by fixed indentation (two spaces or a tab, per the Compose convention). With 4-space indentation or keys after a list dash, the second-layer key highlighting is incomplete. This is a limitation of TextMate grammars, which cannot track arbitrary indentation levels.

## Development

- Open this folder in VS Code and press `F5` to launch an Extension Development Host (the `build` task compiles with `tsc`, then bundles `dist/extension.cjs`, the extension's entry point).
- The extension is written in **TypeScript**: sources live in `src/`. `npm run compile` type-checks and emits to `dist/` (`npm run compile:watch` for incremental builds).
- Lint with ESLint (`npm run eslint`, auto-fix with `npm run eslint:fix`): flat config in `eslint.config.mts`, with type-aware rules for `src/` and Prettier formatting built in. CI runs it before the tests.
- Run the test suite with:
  ```sh
  npm install
  npm test
  ```
  The tests run with [Vitest](https://vitest.dev) (`npm run test:watch` to watch) directly on the TypeScript sources, no compilation needed. The `vscode` API is stubbed for the suites by the shared mock in `test/mocks/vscode.ts`; `test/stub.ts` holds the fake `vscode.Uri` / `TextDocument` doubles and `test/samples.ts` the shared sample documents.

  - `test/unit/extension.test.ts` activates the extension and checks what activation logs plus the broken-cached-schema fallback.
  - `test/unit/diagnostic.test.ts` checks schema-validation diagnostics (valid files, type violations, unknown keys, YAML syntax errors, and the exact line each diagnostic points at).
  - `test/unit/recognition.test.ts` checks compose-file recognition (language id, file-name patterns, the opt-in `includeYml` mode) and the globs shared with `package.json`.
  - `test/unit/errors/describeError.test.ts` checks the human-readable formatting of caught errors.
  - `test/unit/download.test.ts` exercises the schema download against local HTTP servers (redirects, HTTP errors, unparseable responses, cancellation) and the download URL policy.
  - `test/unit/grammar.test.ts` tokenizes a sample with the real TextMate engine (`vscode-textmate` + `vscode-oniguruma`) and checks that the injection scopes land on the right tokens while base YAML scopes are unaffected.
  - `test/unit/hover.test.ts` checks hover path resolution against the real bundled schema (`$ref`/`oneOf` composition, list indices, allowed values) and the rendered Markdown.
  - `test/unit/completion.test.ts` checks schema-driven completions: key suggestions (including between existing keys), value suggestions (enums, booleans) and the inserted `key: ` text.
  - `test/unit/symbol.test.ts` checks the document symbol provider: outline shape, symbol kinds and selection ranges.
- Open a `compose.yaml` sample and check the scopes with the built-in inspector: `Developer: Inspect Editor Tokens and Scopes`.
- Package a `.vsix` with:
  ```sh
  npm install
  npm run vscode:package
  ```
  The runtime dependencies (`ajv`, `yaml`) are bundled into `dist/extension.cjs` by [esbuild](https://esbuild.github.io/) (`npm run bundle`, run automatically by `vsce` through `vscode:prepublish`), so the `.vsix` does not ship `node_modules`: it is smaller and loads faster. esbuild is a dev dependency, so bundling needs no network access. CI checks the package content (bundle and bundled schema present, no `node_modules`, `src` or tests). Check [VSCode: Bundling Extensions](https://code.visualstudio.com/api/working-with-extensions/bundling-extension) for more information.

The extension is ready to package with publisher `ralzareck`. Update the copyright holder in `LICENSE` to your name before publishing.

## Hover documentation

Hovering over any Compose key or value shows its documentation: the resolved property path, the official description from the [compose-spec](https://github.com/compose-spec/compose-spec) schema, the expected type and the allowed values (for enums such as `condition: service_healthy`). This works in files with the `Docker Compose` language and in `compose*.yaml` files opened as plain YAML.

## Autocomplete

While writing a compose file, IntelliSense suggestions are provided from the same schema as validation and hover:

- **Keys** — typing at a mapping position suggests the keys allowed at that level (e.g. top-level `services`, `networks`, `volumes`; service attributes like `image`, `build`, `restart`), each with its official description and expected types. `x-` extension keys are suggested too. Accepting a key suggestion inserts `key: ` including the colon, ready for the value to be typed.
- **Values** — after a key's `:` (trigger characters are `:` and `"`), the allowed values of that key are suggested when the schema defines them: enums (e.g. `restart: always|no|on-failure|unless-stopped`, `condition: service_started|...`) and booleans (`true`/`false` for keys like `tty` or `stdin_open`).

Suggestions follow the same `$ref` / `allOf` resolution as hover, so nested mappings such as `depends_on.<service>.condition` resolve correctly. While a new key is being typed between existing keys, the intermediate (not-yet-valid) YAML parse cannot represent the partial word; suggestions then fall back to the keys of the nearest enclosing mapping instead of disappearing.

## Troubleshooting

If validation does not run on your compose files:

1. **Check the installed version** — validation exists since `0.2.0`. Re-install the latest `.vsix`.
2. **Check the language id** — open a compose file and look at the status bar (bottom right). This extension validates when the file uses the `Docker Compose` language *or* when its file name matches `compose*.yaml` / `docker-compose*.yaml` (including `.yaml.j2` templates). If the status bar shows plain `YAML`, another extension or a `files.associations` entry is claiming the file; validation still runs in that case as long as the file name matches the patterns above, but the Compose keyword highlighting will not.
3. **Check the output log** — run the command `Docker Compose Syntax: Show Output Log`. Every validation pass is logged with the file, the reason it matched, and the diagnostic count, as well as any schema load/compile errors.
4. **Check the squiggle severity** — diagnostics appear as red underlines and in the *Problems* panel (`Ctrl+Shift+M`), filtered by source `docker-compose-syntax`.
5. **Schema download fails with a "Parse Error"** — if **Docker Compose Syntax: Update Compose Schema** reports an error like `could not fetch schema ... Parse Error: JS Exception`, the connection was interrupted or the response was mangled in transit. This is typical behind a corporate proxy, a VPN, or antivirus software with TLS inspection (VS Code routes extension traffic through its own proxy agent, which is sensitive to interception). The download is retried once automatically; if it still fails, validation and hover keep working with the bundled schema — the command only refreshes the optional downloaded copy. First try adding the schema host (`raw.githubusercontent.com` by default) to your proxy or antivirus exceptions. Setting `http.proxySupport` to `off` can confirm the diagnosis, but it disables VS Code's proxy handling for *all* extensions, which can break other network features behind a corporate proxy, so revert it afterwards.
6. **Schema URL rules** — the schema is compiled by the extension, so it is only downloaded over `https`, or over plain `http` from the local machine (`localhost`, `127.0.0.1`, `[::1]`, e.g. a local mirror). Redirects from `https` to any other protocol are refused.

## CI & Publishing

Four GitHub Actions workflows ship with the repository:

- **Pre-Commit Tests** (`.github/workflows/pre-commit-test.yml`) — on every push to `main` and every pull request: installs dependencies, runs the linter (`npm run eslint`), runs `npm test`, packages the extension as a smoke test, checks the `.vsix` content (bundle and bundled schema present, no `node_modules`, `src` or tests) and uploads the `.vsix` as a workflow artifact.
- **PR title validation** (`.github/workflows/pr-title.yml`) — enforces [Conventional Commit](https://www.conventionalcommits.org) titles (`feat:`, `fix:`, `refactor:`, ...) with an uppercase subject on every pull request.
- **Release Drafter** (`.github/workflows/release-drafter.yml`) — keeps a draft release with categorized changelog entries up to date on every push to `main`.
- **Release** (`.github/workflows/release.yml`) — on tags named `v*` (e.g. `v0.2.0`):
  1. runs the test suite,
  2. verifies the tag matches the `version` in `package.json`,
  3. packages the `.vsix` and publishes a GitHub Release with it attached,
  4. publishes to the VS Code Marketplace **if** the `VSCE_PAT` repository secret is set (skipped otherwise).

To enable Marketplace publishing:

1. Create a publisher on the [Marketplace publisher management page](https://marketplace.visualstudio.com/manage) and make sure it matches `publisher` in `package.json`.
2. Create an [Azure DevOps PAT](https://dev.azure.com/_usersSettings/tokens) with the **Marketplace → Manage** scope.
3. Add it as the repository secret `VSCE_PAT` (*Settings → Secrets and variables → Actions*).

To cut a release:

```sh
# bump version first, e.g. npm version patch
npm version patch
git push --follow-tags
```

`npm version` bumps `package.json`, commits and creates the `v<version>` tag, so the tag always matches the manifest.

## Structure

```
├── src/
│   ├── extension.ts                   # entry point: composition root — resolves the singletons,
│   │                                  # injects the SchemaProvider, wires everything together
│   ├── extensionConflicts.ts          # detects conflicting extensions (Docker, vscode-yaml, ...)
│   ├── schema/                        # VS schema handler
│   │   ├── schemaCache.ts             # SchemaCache class: downloaded schema persisted in globalState
│   │   ├── schema.ts                  # Schema class: parse schema JSON, read the bundled copy,
│   │   │                              # hold the active schema object
│   │   ├── validator.ts               # ValidatorService class: Ajv2020 compilation + active validator
│   │   └── schemaProvider.ts          # SchemaProvider: schema lifecycle orchestration
│   │                                  # + "Update Compose Schema" command
│   ├── features/                      # VS Code-facing feature providers
│   │   ├── codeaction/                # quick fixes (e.g. remove the obsolete `version:` key)
│   │   ├── completion/                # schema-driven IntelliSense (provider, constants, utils)
│   │   ├── definition/                # definition & references for YAML anchors/aliases
│   │   ├── diagnostic/                # compose-file recognition + schema diagnostics
│   │   ├── hover/                     # hover documentation (provider + Markdown rendering)
│   │   ├── statusbar/                 # active-schema status bar items (source + viewer)
│   │   └── symbol/                    # document symbols for Outline/breadcrumbs
│   └── lib/                           # shared logic and infrastructure
│       ├── config.ts                  # `dockerComposeSyntax.*` settings access
│       ├── constants.ts               # shared configuration values (patterns, limits, ajv options)
│       ├── documentSelector.ts        # composeSelector(): document selector shared by the providers
│       ├── download.ts                # schema download over HTTP(S): URL policy, retry, cancellation
│       ├── nodeLookup.ts              # extracts description / type / allowed values from a schema node
│       ├── schemaLookup.ts            # resolves a document path inside the schema ($ref, allOf/oneOf)
│       ├── errors/                    # ajvErrors.ts (filter/describe ajv errors), downloadErrors.ts
│       │                              # (download error taxonomy), describeError.ts (caught errors)
│       ├── logger/                    # LogOutputChannel-based logging (provider, levels, types)
│       └── yaml/                      # yamlAst.ts (node/range helpers), yamlDocs.ts (per-document
│                                      # AST cache), yamlPath.ts (key path / node under the
│                                      # cursor), yamlAnchors.ts (anchors & aliases),
│                                      # yamlTags.ts (merge tag documentation)
├── test/                              # Vitest suite, runs on the TypeScript sources directly
│   ├── stub.ts                        # fake vscode.Uri / TextDocument doubles
│   ├── samples.ts                     # shared sample documents
│   ├── mocks/                         # vscode.ts: shared vi.mock("vscode") factory + observable state
│   └── unit/                          # one file per area: extension (activation), diagnostic
│                                      # (validation), recognition, completion, download, errors,
│                                      # grammar, hover, symbol, definition (anchors/aliases),
│                                      # schemaViewer, autoUpdate
├── dist/                              # compiled JavaScript (tsc + esbuild output, generated)
├── esbuild.config.mts                 # bundle script (dist/extension.cjs)
├── eslint.config.mts                  # ESLint flat config (+ Prettier)
├── vitest.config.mts                  # Vitest config (path aliases, node environment)
├── language-configuration.json        # comments, brackets, folding, indentation for the language
├── schemas/
│   └── compose-spec.json              # bundled copy of the official Compose spec schema
├── syntaxes/
│   ├── yaml.tmLanguage.json           # fork of VS Code's YAML grammar, scopeName: source.docker-compose
│   └── docker-compose.tmLanguage.json # injection grammar with Compose keywords
├── tsconfig.json
└── package.json
```

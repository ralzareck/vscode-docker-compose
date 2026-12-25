[![Build Status](https://img.shields.io/github/actions/workflow/status/ralzareck/vscode-docker-compose/pre-commit-test.yml?branch=main&style=flat-square&logo=github)](https://github.com/ralzareck/vscode-docker-compose/actions?query=workflow:"Pre-Commit+Tests")
[![License](https://img.shields.io/github/license/ralzareck/vscode-docker-compose?style=flat-square)](https://github.com/ralzareck/vscode-docker-compose/blob/main/LICENSE)
[![Tag](https://img.shields.io/github/v/tag/ralzareck/vscode-docker-compose?style=flat-square)](https://github.com/ralzareck/vscode-docker-compose/releases/latest)
[![Visual Studio Marketplace](https://img.shields.io/badge/Visual%20Studio%20Marketplace-Available-green?style=flat-square&logo=vscodium)](https://marketplace.visualstudio.com/publishers/ralzareck)
[![Open VSX Registry](https://img.shields.io/badge/Open%20VSX%20Registry-Available-green?style=flat-square&logo=openvsx)](https://open-vsx.org/namespace/ralzareck)

# Docker Compose Syntax

Provides schema and language support for Docker Compose files (`compose.yaml`, `docker-compose.yaml` and their prefixed variants such as `docker-compose.override.yaml`), including Jinja-templated files (`.yaml.j2`) through the dedicated **Jinja Docker Compose** language mode, in [Visual Studio Code](https://code.visualstudio.com/).

For more detail on which files are handled by this extension, see [Which files are handled](#which-files-are-handled)

The highlighting works the same way the [Ansible extension](https://marketplace.visualstudio.com/items?itemName=redhat.ansible) does it: matched files are given a dedicated `docker-compose` language id, built on a bundled YAML grammar with Compose-specific keywords injected on top.
​
## Features

Here is a preview of the features this extension provides:
- Syntax highlighting
- Schema validation
- Hover documentation and autocomplete 

### Syntax highlighting
Allows to identify different elements of the Docker Compose files through different highlights:​
- Top-level keys (`services`, `networks`, `volumes`, `configs`, `secrets`, `name`, `include`, `x-*`)
- Element names (the service, network, volume, ... names under a top-level key)
- Property keys (`image`, `build`, `ports`, `environment`, `depends_on`, ...)
- Well-known enum values (`restart: always`, `condition: service_healthy`, ...)
- Variable interpolation (`${VAR:-default}`, `$HOME`)

In the **Jinja Docker Compose** language mode, Jinja tokens are highlighted on top:​
- Expressions (`{{ version }}`)
- Statements (`{% if %}`, `{% endif %}`)
- Comments (`{# not rendered #}`)

Everything else (strings, comments, numbers, booleans, anchors, tags) is highlighted by the embedded YAML grammar. Jinja tokens are only highlighted in the Jinja Docker Compose mode — plain Docker Compose files keep strict highlighting, where `{{ ... }}` is just text.

Colors come from standard TextMate scopes, providing default color settings — see [Customizing colors](#customizing-colors).

### Schema validation​
Allows to identify errors that are written in Docker Compose files:
- Validates against the official [compose-spec JSON schema](https://github.com/compose-spec/compose-spec/blob/main/schema/compose-spec.json) on open and on every change.
- Errors underline the offending key or value: unknown properties name the extra key, enum errors list the allowed values.
- An unknown property that is one typo away from a schema-known key gets a "did you mean" **Quick Fix** (light-bulb): `enviroment` offers *Rename to 'environment'*, preserving the key's quoting style.
- YAML syntax errors are reported first and stop schema validation until fixed.
- Multi-document YAML files (a second `---` after content) are rejected the way `docker compose` does: a single error marks the second document instead of silently validating only the first one.
- YAML merge keys (`<<: *anchor`) are resolved before validation, so shared `x-` extension blocks are validated as if merged — like Docker Compose does.
- Compose **variable interpolation** is tolerated the way `docker compose` applies it: `${VAR}` spans (including `${VAR:-default}` / `${VAR:?err}` forms) are substituted with same-length placeholders before validation, so templated values produce no false type/enum errors. The `$$` escape is respected (left as literal text, like `docker compose`), and bare `$VAR` is left alone. Errors pointing outside interpolations are still reported.
- The obsolete top-level `version:` key gets a warning (Docker Compose ignores it). A **Quick Fix** (light-bulb) removes the whole line.
- **Works offline**: the schema is bundled with the extension.

The command **Docker Compose Syntax: Update Compose Schema** downloads a fresh copy and caches it; the status bar shows which copy is active.

It is possible to use other schemes by changing the configuration **dockerComposeSyntax.schemaUrl** — see [Settings](#settings).

### Hover documentation
Hovering over any Compose key or value shows the official description from the compose-spec schema, the expected type and the allowed values (for enums such as `condition: service_started|service_healthy|...`). Hovering a Compose merge tag (`!override`, `!reset`) explains how the value behaves when anchors are merged.

### Autocomplete & Suggestions
Autocompletion and suggestions can be used with two types of values:
- **Keys**: typing at a mapping position suggests the keys allowed at that level (top-level `services`, `networks`, ...; service attributes like `image`, `build`, `restart`), each with its official description and expected types. `x-` extension keys are suggested too. Accepting a suggestion inserts `key: ` ready for the value.
- **Values**: after a key's `:`, the allowed values are suggested when the schema defines them: enums (`restart: always|no|on-failure|unless-stopped`) and booleans (`tty: true|false`).

Suggestions follow the schema's `$ref` / `allOf` resolution, so nested mappings such as `depends_on.<service>.condition` resolve correctly.

### Outline and navigation

Document symbols for services, networks, volumes, configs and secrets — the VS Code Outline view, breadcrumbs and `Ctrl+Shift+O` all work in compose files.

Items are only represented by their names, not the full path.

### Anchor navigation

Compose files share service configuration through YAML anchors, which Compose itself offers no navigation for. This extension does:

- **Go to Definition** on a `*alias` (including `<<: *alias`) jumps to its `&anchor` definition.
- **Find All References** on an anchor lists every alias use in the file.

### Cross-reference navigation and checks

Compose files wire services together through names, which the schema cannot check (any string is a valid value). This extension understands those references:

- **Go to Definition** on a reference jumps to the top-level key it names: a service in `depends_on`, a network under `networks`, a named-volume mount source, a config or secret name.
- **Rename** (F2) on a name — at its definition or at any reference — updates every occurrence in the document: the `db:` key plus its `depends_on` entries, a network key plus its uses, a named volume plus its mount sources, a config/secret plus its grants. Quoting is preserved, and short-syntax volume mounts only edit the volume-name prefix. Like the checks below, the edits are scoped to the current document (files using `include:` rename their local occurrences only), the implicit `default` network is not renameable, and names inside Jinja template spans are left alone.
- An unknown reference gets a warning — `docker compose` fails the project at load time on an undefined service, network, config or secret, and the warning points at the exact name. Named volumes never warn (compose creates them on first use), the implicit `default` network is always fine, and files with a top-level `include:` are skipped since included files may define the names.

### Code folding

Every block mapping or sequence that spans multiple lines (`services:`, each service, `environment:`, port lists, ...) is a collapsible region, starting at its key's line. Works in both language modes; regions follow the YAML structure, not just indentation.

### Schema status bar

Two status bar items appear while a compose file is the active editor (they hide when focus moves to any other file, since the schema only applies to compose documents):

- The **schema item** shows which schema copy is active (bundled or downloaded); clicking it runs the update command.
- The item next to it opens a **read-only view of the active schema** content, which refreshes in place when the schema is updated.

With `dockerComposeSyntax.autoUpdateDays`, a downloaded schema older than that many days is refreshed automatically at activation.

## Commands

| Command                                        | Description                                                  |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `Docker Compose Syntax: Update Compose Schema` | Download a fresh schema from the configured URL and cache it |
| `Docker Compose Syntax: Show Compose Schema`   | Open a read-only view of the active schema                   |
| `Docker Compose Syntax: Show Output Log`       | Open the extension's output channel                          |

## Settings

All settings are under the **`dockerComposeSyntax`** main key:
| Setting               | Default                                                                                                      | Description                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `includeYml`          | `false`                                                                                                      | Also validate, hover and complete `compose*.yml` / `docker-compose*.yml` files whose language is plain `YAML` |
| `schemaUrl`           | [Official compose-spec URL](https://github.com/compose-spec/compose-spec/blob/main/schema/compose-spec.json) | URL the update command downloads from. Machine-scoped: user or remote settings only, never workspace settings |
| `autoUpdateDays`      | `0`                                                                                                          | Auto-refresh a downloaded schema older than this many days, checked at activation. `0` disables               |
| `warnObsoleteVersion` | `true`                                                                                                       | Warn on the obsolete top-level `version:` key                                                                 |
| `logLevel`            | `INFO`                                                                                                       | Minimum level for the output log (`OFF`...`TRACE`)                                                            |

## Customizing colors

Each highlighting layer uses a standard TextMate scope prefix, so themes color it automatically. To re-color a layer, target the scope in `editor.tokenColorCustomizations`:
​
```json
{
  "editor.tokenColorCustomizations": {
    "textMateRules": [
      { "scope": "keyword.control.docker-compose", "settings": { "foreground": "#4EC9B0" } },
      { "scope": "entity.name.function.docker-compose", "settings": { "foreground": "#9CDCFE" } }
    ]
  }
}
```
​Here are the different scopes that can be used:
| Name                                | Scope                                          |
| ----------------------------------- | ---------------------------------------------- |
| Top-level keys                      | `keyword.control.docker-compose`               |
| Element names under a Top-level key | `entity.name.type.docker-compose`              |
| Main property keys of elements      | `entity.name.function.docker-compose`          |
| Well-known enum values              | `constant.character.set.regexp.docker-compose` |
| Variable interpolation              | `variable.other.docker-compose`                |
| Other sub-property keys of elements | `constant.character.docker-compose`            |

Check the exact scopes of any token with the built-in command `Developer: Inspect Editor Tokens and Scopes`.
​
## Which files are handled

- Files with the **Docker Compose** language id: highlighting, validation, hover, autocomplete and symbols.
- Files named `compose*.yaml` / `docker-compose*.yaml` (including `.override` and `.prod`-style variants) opened as plain **YAML**: validation, hover, autocomplete and symbols — highlighting requires the `docker-compose` language mode.
- `.yml` names are **not** claimed by default (they are shared with other tools): set `dockerComposeSyntax.includeYml` to `true` for validation/hover/completion on plain-`yaml` `.yml` files, or associate them explicitly:
  ```json
  { "files.associations": { "compose*.yml": "docker-compose" } }
  ```
- Jinja-templated files (`*.yaml.j2`, plus anything you switch to the **Jinja Docker Compose** language mode): full highlighting, hover, autocomplete, symbols and **template-aware validation** — inline Jinja tokens (`{% if %}`, `{{ var }}`, `{# #}`) are tolerated, so only the real YAML structure is validated while the templated parts produce no false errors.
  ```json
  { "files.associations": { "compose*.yaml.j2": "jinja-docker-compose" } }
  ```
  Plain `docker-compose` files keep the strict validation: there, `{{ ... }}` is reported as a syntax error, exactly as `docker compose` would reject it.
- Only real documents are validated (`file`, `untitled`, `vscode-remote`): read-only views such as git diffs are skipped, and files larger than 2 MB are skipped.

## Known trade-offs

- If the Docker extension (`ms-azuretools.vscode-docker`) is installed, it already owns `docker-compose.yml` with its own language and diagnostics.
- Compose files get the `docker-compose` language id, so `redhat.vscode-yaml` will not validate them directly (same trade-off as the Ansible extension — which is why this extension ships its own validator). A `contributes.yamlValidation` entry is also included: if you associate compose files with plain `yaml` via `files.associations`, `redhat.vscode-yaml` validates them with the same bundled schema (but keyword highlighting is lost in that case).
- The second-layer (element names) highlighting finds keys by fixed indentation (two spaces or a tab, the Compose convention). With 4-space indentation or keys after a list dash, that layer is incomplete — a TextMate grammar limitation.
- A complete Jinja grammar is bundled (so this extension does not rely on having the Jinja extension installed), which requires a dummy language ID: **`dc-jinja-embedding`**. It is not meant to be used — you may notice it in the language-mode picker.

## Troubleshooting

If validation does not run on your compose files:

1. **Check the language id** (status bar, bottom right) — the extension validates when the file uses the `Docker Compose` language *or* its file name matches the `compose*.yaml` / `docker-compose*.yaml` patterns above.
2. **Check the output log** — run `Docker Compose Syntax: Show Output Log`. Every validation pass is logged with the file, the reason it matched, and the diagnostic count.
3. **Schema download fails with "Parse Error"** — typical behind a corporate proxy, VPN or antivirus with TLS inspection. The download is retried once; if it still fails, validation keeps working with the bundled schema. Try adding the schema host (`raw.githubusercontent.com` by default) to your proxy exceptions.
4. **Schema URL rules** — downloads are `https` only (or plain `http` from `localhost`); redirects out of `https` are refused.

## Development

```sh
npm install
npm test                 # Vitest suite (no compilation needed)
npm run compile          # tsc type-check + emit to dist/
npm run eslint           # lint (Prettier formatting built in)
npm run vscode:package   # build a .vsix
```

Open the folder in VS Code and press `F5` to launch an Extension Development Host.
- Implementation and source structure: [src/README.md](src/README.md)
- Test suite and architecture: [test/README.md](test/README.md)
# Docker Compose Syntax

Syntax highlighting and schema validation for Docker Compose files (`compose.yaml`, `compose.yml`, `docker-compose.yml`, `docker-compose.yaml` and their prefixed variants such as `docker-compose.override.yml`).

The highlighting works the same way the [Ansible extension](https://marketplace.visualstudio.com/items?itemName=redhat.ansible) does it:

- Matched files are given a dedicated `docker-compose` language id.
- The base grammar is a bundled fork of VS Code's YAML grammar under the scope name `source.docker-compose` (all scopes are renamed `.docker-compose` so plain YAML files are unaffected).
- A TextMate **injection grammar** is injected into `source.docker-compose` to highlight Compose-specific keywords on top of the YAML syntax.

## What gets highlighted

| Content | Example | Scope |
| --- | --- | --- |
| Top-level keys | `services`, `networks`, `volumes`, `configs`, `secrets`, `name`, `include`, `x-*` | `support.type.docker-compose` |
| Property keys (services, build, deploy, healthcheck, networks, volumes, ...) | `image`, `build`, `ports`, `environment`, `depends_on`, `context`, `target`, ... | `entity.other.attribute-name.docker-compose` |
| Well-known enum values | `restart: always`, `condition: service_healthy` | `constant.language.docker-compose` |
| Variable interpolation | `${VAR:-default}`, `$HOME` | `variable.other.docker-compose` |

Everything else (strings, comments, numbers, booleans, anchors, tags) is highlighted by the embedded YAML grammar.

## Schema validation

The extension validates compose files against the official [compose-spec JSON schema](https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json):

- The schema (JSON Schema draft 2020-12) is compiled with `ajv` and checked on open and on every change.
- Errors are reported as editor diagnostics, underlining the offending key or value.
- YAML syntax errors are reported first and stop schema validation until fixed.
- A bundled copy of the schema is used offline; the command **Docker Compose Syntax: Update Compose Schema** downloads a fresh copy from `dockerComposeSyntax.schemaUrl` (configurable) and caches it.

## Known trade-offs

- Compose files get the `docker-compose` language id, so `redhat.vscode-yaml` (whose document selector only matches the `yaml` language) will not validate them directly. This is the same trade-off as the Ansible extension — which is why this extension ships its own validator. A `contributes.yamlValidation` entry is also included, so if you associate compose files with the plain `yaml` language via `files.associations`, `redhat.vscode-yaml` will validate them with the same bundled schema (but the keyword highlighting is lost in that case):
  ```json
  {
    "files.associations": {
      "compose*.yml": "yaml",
      "docker-compose*.yml": "yaml"
    }
  }
  ```

## Development

- Open this folder in VS Code and press `F5` to launch an Extension Development Host with the grammar loaded.
- Run the test suite with:
  ```sh
  npm install
  npm test
  ```
  - `test/extension.test.js` runs `extension.js` against a stubbed `vscode` API and checks schema-validation diagnostics (valid files, type violations, unknown keys, YAML syntax errors, and the exact line each diagnostic points at).
  - `test/grammar.test.js` tokenizes a sample with the real TextMate engine (`vscode-textmate` + `vscode-oniguruma`) and checks that the injection scopes land on the right tokens while base YAML scopes are unaffected.
- Open a `compose.yaml` sample and check the scopes with the built-in inspector: `Developer: Inspect Editor Tokens and Scopes`.
- Package a `.vsix` with:
  ```sh
  npm install
  npx @vscode/vsce package
  ```
  (do not pass `--no-dependencies`; the validator's runtime dependencies must be bundled)

The extension is ready to package with publisher `ralzareck`. Update the copyright holder in `LICENSE` to your name before publishing.

## Structure

```
├── extension.js                       # schema validation (ajv 2020-12) and diagnostics
├── test/                              # node test suite (npm test)
├── language-configuration.json        # comments, brackets, folding, indentation for the language
├── schemas/
│   └── compose-spec.json              # bundled copy of the official Compose spec schema
├── syntaxes/
│   ├── yaml.tmLanguage                # fork of VS Code's YAML grammar, scopeName: source.docker-compose
│   └── docker-compose.tmLanguage.json # injection grammar with Compose keywords
└── package.json
```

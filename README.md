# Docker Compose Syntax

Syntax highlighting for Docker Compose files (`compose.yaml`, `compose.yml`, `docker-compose.yml`, `docker-compose.yaml` and their prefixed variants such as `docker-compose.override.yml`).

It works the same way the [Ansible extension](https://marketplace.visualstudio.com/items?itemName=redhat.ansible) does it:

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

## Known trade-offs

- Compose files get the `docker-compose` language id, so `redhat.vscode-yaml` (whose document selector only matches the `yaml` language) will not attach the Compose schema automatically. This is the same trade-off as the Ansible extension. If you prefer schema validation over keyword highlighting, add to your user settings:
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
- Open a `compose.yaml` sample and check the scopes with the built-in inspector: `Developer: Inspect Editor Tokens and Scopes`.
- Package a `.vsix` with:
  ```sh
  npx @vscode/vsce package
  ```

Before publishing, change `publisher` in `package.json` to your Marketplace publisher id.

## Structure

```
├── language-configuration.json        # comments, brackets, folding, indentation for the language
├── syntaxes/
│   ├── yaml.tmLanguage                # fork of VS Code's YAML grammar, scopeName: source.docker-compose
│   └── docker-compose.tmLanguage.json # injection grammar with Compose keywords
└── package.json
```

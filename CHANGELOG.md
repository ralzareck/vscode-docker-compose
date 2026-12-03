# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added

- GitHub Actions workflows: CI (tests + packaging smoke on push/PR) and Release (on `v*` tags: tests, GitHub release with the packaged `.vsix`, and optional Marketplace publishing via the `VSCE_PAT` secret).

## [0.2.0]

### Added

- Schema validation of compose files against the official compose-spec JSON schema (draft 2020-12) with `ajv`, reported as editor diagnostics.
- Bundled schema copy and the `Docker Compose Syntax: Update Compose Schema` command with the configurable `dockerComposeSyntax.schemaUrl` setting.
- `contributes.yamlValidation` entry so plain-`yaml`-associated compose files validate with the same schema.
- Test suite (`npm test`) covering the validator and the TextMate grammars.

## [0.1.0] - 2025-01-01

### Added

- `docker-compose` language id for `compose*.yml`, `compose*.yaml`, `docker-compose*.yml` and `docker-compose*.yaml` files.
- Bundled YAML base grammar (`source.docker-compose`) forked from VS Code's YAML grammar.
- Injection grammar highlighting Compose top-level keys, property keys, enum values and `${VAR}` interpolation.
- Language configuration: `#` comments, bracket matching, auto-closing pairs, folding, 2-space indentation defaults.

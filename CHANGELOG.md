# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0] - 2025-01-01

### Added

- `docker-compose` language id for `compose*.yml`, `compose*.yaml`, `docker-compose*.yml` and `docker-compose*.yaml` files.
- Bundled YAML base grammar (`source.docker-compose`) forked from VS Code's YAML grammar.
- Injection grammar highlighting Compose top-level keys, property keys, enum values and `${VAR}` interpolation.
- Language configuration: `#` comments, bracket matching, auto-closing pairs, folding, 2-space indentation defaults.

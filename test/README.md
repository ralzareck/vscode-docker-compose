# Tests — `test/`

This folder holds the Vitest suite. The extension implementation is documented in [src/README.md](../src/README.md); the user-facing documentation in the repository [README](../README.md).

## Running

```sh
npm install
npm test            # single run
npm run test:watch  # watch mode
npx vitest run test/unit/features/hover.test.ts   # one file
```

Current state: **36 files, 483 tests, all green** (plus `npm run eslint` and `npx tsc -p ./` as part of the pre-commit checks). CI (`.github/workflows/pre-commit-test.yml`) runs the linter, the suite and the packaging smoke test on every push and PR.

## Architecture

### No VS Code instance — unit tests on TypeScript sources

The suite runs on the **TypeScript sources directly** (no compilation step) in a plain **Node environment** — no `@vscode/test-electron`, no jsdom. That is what makes it fast enough to run before every commit. The trade-off: everything that talks to the `vscode` API must be stubbed, which is what the three shared modules below are for.

`vitest.config.mts` pins the rules of the game:

- only `test/unit/**/*.test.ts` runs (a stale compiled copy under `dist/` can never leak in);
- `@src`, `@test` and `@root` path aliases mirror `tsconfig.json`;
- `globals: false` — every suite imports `describe`/`it`/`expect` explicitly;
- a 10 s timeout (the TextMate and alias-budget tests need the headroom).

### The three layers of test doubles

**1. `test/mocks/vscode.ts` — the `vscode` API stub.**
A factory (`createVscodeStub()`) returning exactly the subset of the `vscode` API the extension touches: stub classes (`Position`, `Range`, `Diagnostic`, `Hover`, `MarkdownString`, `CompletionItem`, `DocumentSymbol`, `TextEdit`, `WorkspaceEdit`, `CodeAction`, `Location`, `EventEmitter`, `Uri`), plus registration functions for diagnostics, commands, providers, status bar items and content providers.

It is installed per suite with a **hoisted** `vi.mock` (the factory must be dynamic because it is hoisted above every import):

```ts
vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub({ get: () => "INFO" }); // optional config reader
});
```

Crucially, the module also **exports observable state** that the stubbed `vscode` writes into and the tests read out: `logLines`, `storedDiagnostics`, `warnings`, `settings`, `configListeners`, `textDocuments`, `statusBarItems`, `registeredCommands` / `executedCommands`, `contentProviders`, `statusBarMessages`. This turns "the extension called VS Code correctly" into plain assertions on arrays and maps.

**2. `test/stub.ts` — document doubles.**
`fileUri(fsPath)` and `fakeDoc(text, overrides)`. `fakeDoc` implements the members providers actually read (`languageId`, `fileName`, `uri`, `version`, `getText`, plus a **real `positionAt`/`offsetAt`** conversion over the text), cast to `vscode.TextDocument`. Real offset→position math means tests can assert the exact line/column a diagnostic points at.

**3. `test/samples.ts` — shared documents.**
Ready-made compose file texts (valid samples, anchor/merge-tag exercises, oversized inputs) reused across suites so behavior stays comparable between features.

### When doubles are not enough

Some behavior is worth testing against the *real* thing rather than a stub:

- **Grammar** (`features/grammar.test.ts`): tokenizes samples with the real TextMate engine (`vscode-textmate` + `vscode-oniguruma`) under both root scopes (`source.docker-compose` and `source.jinja-docker-compose`) and asserts the Compose and Jinja injection scopes land on the right tokens, the base YAML scopes are unaffected, and the Jinja scopes never leak into plain docker-compose documents.
- **Download** (`lib/download.test.ts`): spins up real local HTTP servers and exercises redirects, HTTP errors, unparseable responses, cancellation and the URL policy end-to-end.
- **Schema resolution** (`lib/schemaLookup.test.ts`, `features/hover.test.ts`): runs against the real bundled `schemas/compose-spec.json`, so `$ref` / `allOf` / `oneOf` / `patternProperties` resolution is tested against the actual schema the extension ships.

### What is tested where — the mapping

The suite mirrors `src/` one-to-one, split by layer:

- `test/unit/lib/...` tests the **pure logic** directly (functions, edge cases, boundaries);
- `test/unit/features/...` tests the **providers' behavior** through their public entry points, with the vscode stub;
- `test/unit/schema/...` tests the **schema lifecycle** (auto-update, viewer);
- `test/unit/errors/` and `test/unit/extension.test.ts` cover the remaining cross-cutting pieces (error formatting; activation wiring and the broken-cached-schema fallback).

## Structure

```
test/
├── mocks/
│   └── vscode.ts                    # shared vi.mock("vscode") factory (createVscodeStub)
│                                    #   + observable state (diagnostics, logs, settings, ...)
├── stub.ts                          # fileUri() / fakeDoc() document doubles
├── samples.ts                       # shared sample documents
└── unit/
    ├── extension.test.ts            # activation: what is registered, logged; broken-cache fallback
    ├── errors/
    │   ├── describeError.test.ts    # human-readable formatting of caught errors
    │   └── ajvErrors.test.ts        # ajv error describing + the composition-noise filtering
    ├── features/
    │   ├── recognition.test.ts      # compose-file recognition (language id, file names, includeYml,
    │   │                            #   recognizeComposeDocument mode + reason)
    │   ├── diagnostic.test.ts       # schema-validation diagnostics + exact ranges
    │   ├── diagnosticReferences.test.ts  # unknown depends_on/network/config/secret warnings
    │   ├── diagnosticTemplates.test.ts  # diagnostics on jinja-docker-compose documents (template-aware validation)
    │   ├── diagnosticInterpolation.test.ts  # diagnostics on ${VAR} interpolation (plain + jinja modes)
    │   ├── diagnosticMultiDocument.test.ts  # multi-document streams: one error, pipeline stops
    │   ├── hover.test.ts            # cursor-path resolution + rendered Markdown (real schema)
    │   ├── completion.test.ts       # key/value suggestions, inserted text, mid-typing fallback
    │   ├── symbol.test.ts           # outline shape, symbol kinds, selection ranges
    │   ├── definition.test.ts       # anchor/alias definition + references, merge-tag
    │   │                            #   hovers, cross-reference definition
    │   ├── codeAction.test.ts       # quick fixes (remove obsolete `version:`, rename
    │   │                            #   near-miss unknown properties)
    │   ├── folding.test.ts          # folding ranges for block mappings/sequences
    │   ├── rename.test.ts           # cross-reference rename (definition + references, quoting, guards)
    │   ├── statusBar.test.ts        # editor-scoped status bar items + mode-switch re-validation (close + open)
    │   └── grammar.test.ts          # TextMate tokenization with the real engine
    ├── lib/
    │   ├── compose/
    │   │   └── composeRefs.test.ts  # reference collection, cursor lookup, resolution,
    │   │                            #   definition lookup, name offsets, name validation
    │   ├── config.test.ts           # isTooLarge boundary (UTF-8 bytes), getConfig defaults
    │   ├── logger.test.ts           # lazy singleton, cached level + setLevelFromConfig, listener refresh
    │   ├── logLevels.test.ts        # log-level string <-> enum conversion
    │   ├── schemaLookup.test.ts     # $ref / branchesOf / path resolution (+ real bundled schema)
    │   ├── download.test.ts         # fetchJson against real local HTTP servers, URL policy
    │   ├── editDistance.test.ts     # Levenshtein distances, closestMatch() thresholds
    │   ├── template/
    │   │   ├── jinja.test.ts        # Jinja span scanning, same-length substitution, overlap filter
    │   │   └── interpolation.test.ts  # compose ${VAR} span scanning, $$ escape, placeholders
    │   └── yaml/
    │       ├── yamlAst.test.ts      # JSON Pointer keys, node lookup, ranges, whole lines
    │       ├── yamlDocs.test.ts     # YamlDocCache: versioning, eviction, invalidation
    │       ├── yamlPath.test.ts     # keyValue() of scalar/alias/complex keys
    │       ├── yamlTags.test.ts     # merge-tag recognition + hover Markdown
    │       └── multiDocument.test.ts  # second-document detection state machine
    └── schema/
        ├── autoUpdate.test.ts       # stale-schema auto-refresh at activation
        ├── schemaUtils.test.ts      # stateless schema-text functions (parse, bundled read)
        └── schemaViewer.test.ts     # compose-schema:// content provider + in-place refresh
```

## Conventions and gotchas

- **Distinct URIs per test.** `YamlDocCache` is keyed by document URI, and `fakeDoc` defaults every document to `version: 1` — two tests sharing a URI would see each other's cached AST. Each suite gives its documents unique paths (e.g. `docFor(name)` in the definition suite) or calls `YamlDocCache.getInstance().clear()` in a `beforeEach`.
- **Version bumps force re-parses.** To test an edit, build the changed document with `{ version: 2 }` — the cache keys entries by version.
- **State persists within a file, not across files.** Vitest gives every test file its own module registry, so the mock state never leaks between files; within one file it persists across tests (the suites rely on that: activate once in `beforeAll`, assert on what was recorded).
- **Observable state over spies.** Assertions read the exported arrays/maps from `@test/mocks/vscode` instead of spying on calls, which keeps tests robust to refactoring.
- **Zero-warning policy applies to tests too** — `npm run eslint` (with Prettier) covers `test/` the same as `src/`; new code must be `--fix`-clean before commit.

### Adding a test

1. Pick the folder that mirrors the code under test (`unit/lib/...` for pure functions, `unit/features/...` for provider behavior).
2. Copy the header pattern of a neighboring file: the `vi.mock("vscode", ...)` block (only if the code under test touches the API), the `describe`/`it` imports, and the shared doubles from `@test/stub` / `@test/samples`.
3. If the vscode stub is missing a member the code uses, extend `createVscodeStub()` and export new observable state for it — that keeps all doubles in one place and reusable.
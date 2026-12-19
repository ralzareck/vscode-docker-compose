/**
 * Tests for src/extension.ts (schema validation + document recognition) —
 * Vitest version of extension.test.ts.
 *
 * The real extension code runs against a vi.mock('vscode') stub. Unlike the
 * plain-Node suite, the TypeScript source is imported directly (no compiled
 * dist/ needed); the vi.mock factory is hoisted above every import, so the
 * Module._load hook and the late require() dance disappear.
 */
import { describe, test, expect, beforeAll, vi } from "vitest";
import * as path from "path";

// Plain imports of the TypeScript source — no compiled dist/, no require().
import { activate, isComposeDocument } from "@src/extension";
import { composeSelector } from "@src/lib/documentSelector";
import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { HoverProvider } from "@src/features/hover/hoverProvider";
import {
  COMPOSE_FILE_GLOBS,
  COMPOSE_FILENAME_PATTERN,
} from "@src/lib/constants";
import { SAMPLE_EXTENSION } from "@test/samples";
import { fakeDoc, fileUri } from "@test/stub";
import manifest from "@root/package.json";

const repo = path.resolve(__dirname, "..", "..");

// The stub and its observable state are created inside vi.hoisted() because
// vi.mock() factories are hoisted above all statements in the file.
const h = vi.hoisted(() => {
  // Minimal stand-ins for the vscode geometry classes used by the extension.
  class Position {
    line: number;
    character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }
  class Range {
    start: Position;
    end: Position;
    constructor(a: Position, b: Position) {
      this.start = a;
      this.end = b;
    }
  }
  class Diagnostic {
    range: Range;
    message: string;
    severity?: number;
    tags?: number[];
    // severity is optional, as in the real vscode API.
    constructor(range: Range, message: string, severity?: number) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  }

  // Diagnostics recorded by the stubbed collection, keyed by uri.fsPath: lets
  // the suite observe what diagnosticProvider.validateDocument() actually reported.
  const storedDiagnostics = new Map<string, Diagnostic[]>();
  // Warning messages shown to the user (schema fallback test).
  const warnings: string[] = [];
  // Values served by the stubbed workspace.getConfiguration() (tests override them).
  const settings: Record<string, unknown> = {};
  // Listeners registered with workspace.onDidChangeConfiguration().
  const configListeners: Array<(event: unknown) => void> = [];
  // Lines written to the output channel (activation / logging tests).
  const logLines: string[] = [];
  // The fake workspace's open documents (driven by the textDocuments tests).
  const textDocuments: unknown[] = [];

  // Stub of the subset of the vscode API the extension touches.
  class Hover {
    contents: unknown;
    constructor(contents: unknown) {
      this.contents = contents;
    }
  }
  class MarkdownString {
    value: string;
    constructor(value: string) {
      this.value = value;
    }
  }
  interface Extension {
    packageJSON: {
      id: string;
      displayName: string;
    };
  }
  const stubVscode: Record<string, unknown> = {
    Position,
    Range,
    Diagnostic,
    Hover,
    MarkdownString,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    DiagnosticTag: { Unnecessary: 1, Deprecated: 2 },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: { fsPath?: string } | null, diags: Diagnostic[]) =>
          storedDiagnostics.set(uri?.fsPath ?? "", diags),
        delete: (uri: { fsPath?: string } | null) =>
          storedDiagnostics.delete(uri?.fsPath ?? ""),
      }),
      registerHoverProvider: () => ({ dispose() {} }),
      registerCompletionItemProvider: () => ({ dispose() {} }),
      registerDocumentSymbolProvider: () => ({ dispose() {} }),
    },
    workspace: {
      onDidOpenTextDocument: () => ({ dispose() {} }),
      onDidChangeTextDocument: () => ({ dispose() {} }),
      onDidCloseTextDocument: () => ({ dispose() {} }),
      onDidChangeConfiguration: (listener: (event: unknown) => void) => {
        configListeners.push(listener);
        return { dispose() {} };
      },
      textDocuments,
      getConfiguration: () => ({ get: (key: string) => settings[key] }),
    },
    extensions: {
      onDidChange: () => ({ dispose() {} }),
      getExtension: (name: string): Extension | undefined => {
        const testPackages = [{ id: "test", displayName: "Hello World" }];
        let extension: Extension | undefined = undefined;
        testPackages.forEach((v) => {
          if (v.id == name) {
            extension = { packageJSON: v };
          }
        });
        return extension;
      },
    },
    commands: { registerCommand: () => ({ dispose() {} }) },
    window: {
      showErrorMessage: async () => {},
      showWarningMessage: (message: string) => {
        warnings.push(message);
        return Promise.resolve();
      },
      showInformationMessage: async () => {},
      // LogOutputChannel (createOutputChannel(name, { log: true })): the level
      // methods record in the same "[ts] [LEVEL] message" format lib/logging's
      // appendLine uses, so the log-content assertions see one uniform stream.
      createOutputChannel: () => ({
        appendLine(line: string) {
          logLines.push(line);
        },
        trace(message: string) {
          logLines.push(`[${new Date().toISOString()}] [TRACE] ${message}`);
        },
        debug(message: string) {
          logLines.push(`[${new Date().toISOString()}] [DEBUG] ${message}`);
        },
        info(message: string) {
          logLines.push(`[${new Date().toISOString()}] [INFO] ${message}`);
        },
        warn(message: string) {
          logLines.push(`[${new Date().toISOString()}] [WARN] ${message}`);
        },
        error(message: string) {
          logLines.push(`[${new Date().toISOString()}] [ERROR] ${message}`);
        },
        show() {},
        dispose() {},
      }),
    },
  };

  return {
    Position,
    Range,
    Diagnostic,
    storedDiagnostics,
    warnings,
    settings,
    configListeners,
    logLines,
    textDocuments,
    stubVscode,
  };
});
vi.mock("vscode", () => h.stubVscode);

const {
  Position,
  Range,
  Diagnostic,
  storedDiagnostics,
  warnings,
  settings,
  configListeners,
  logLines,
  textDocuments,
} = h;

// Test documents derived from the valid sample, each violating one rule.
const badType = SAMPLE_EXTENSION.replace(
  "      replicas: 3",
  "      replicas: true",
);
const badTopKey = "servicesz:\n  web:\n    image: nginx\n";
const badUnknownProp = "services:\n  web:\n    image: nginx\n    imag: bad\n";
const invalidYaml = "services:\n  web:\n   - broken\n  [oops";

const messages = (diags: InstanceType<typeof Diagnostic>[]): string =>
  JSON.stringify(diags.map((d) => d.message));

// Activation context good enough for loadValidator() to pick the bundled schema.
const context = {
  subscriptions: [] as unknown[],
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

// What activation alone logged (later tests log errors on purpose).
let activationLog: string[] = [];

beforeAll(() => {
  activate(context as unknown as Parameters<typeof activate>[0]);
  activationLog = logLines.slice();
});

// .yml documents (opt-in dockerComposeSyntax.includeYml, off by default).
const ymlDoc = (text: string, extra: Record<string, unknown> = {}) =>
  fakeDoc(
    text,
    Object.assign(
      {
        languageId: "yaml",
        fileName: "/proj/docker-compose.yml",
        uri: fileUri("/proj/docker-compose.yml"),
      },
      extra,
    ),
  );
// Fire the configuration-change listeners the stub recorded during activate().
const configChange = (key: string) =>
  configListeners.forEach((l) =>
    l({ affectsConfiguration: (k: string) => k === key }),
  );

describe("extension", () => {
  const schemaProvider = SchemaProvider.getInstance();
  const diagnosticProvider = DiagnosticProvider.getInstance();
  const hoverProvider = new HoverProvider(SchemaProvider.getInstance());

  test("valid file -> 0 diagnostics", () => {
    const okDiags = diagnosticProvider.validateText(fakeDoc(SAMPLE_EXTENSION));
    expect(okDiags, messages(okDiags)).toHaveLength(0);
  });

  test("bad type -> 1 diagnostic mentioning type, on the replicas line", () => {
    const typeDiags = diagnosticProvider.validateText(fakeDoc(badType));
    expect(typeDiags, messages(typeDiags)).toHaveLength(1);
    expect(typeDiags[0].message).toMatch(/integer|string/i);
    const typeLine = badType
      .split("\n")
      .findIndex((l) => l.includes("replicas: true"));
    expect(typeDiags[0].range.start.line).toBe(typeLine);
  });

  test("unknown top-level key -> 1 diagnostic on line 1", () => {
    const topDiags = diagnosticProvider.validateText(fakeDoc(badTopKey));
    expect(topDiags.length, messages(topDiags)).toBeGreaterThanOrEqual(1);
    expect(topDiags[0].range.start.line).toBe(0);
  });

  test("unknown service key -> 1 diagnostic on line 4, naming the property", () => {
    const propDiags = diagnosticProvider.validateText(fakeDoc(badUnknownProp));
    expect(propDiags.length, messages(propDiags)).toBeGreaterThanOrEqual(1);
    expect(propDiags[0].range.start.line).toBe(3);
    expect(propDiags[0].message).toContain("'imag'");
  });

  // --- Regression tests from the full review ------------------------------

  test("150 references to one anchor -> no exception, 0 diagnostics", () => {
    const manyAliases =
      "x-log: &log\n  driver: json-file\nservices:\n" +
      Array.from(
        { length: 150 },
        (_, i) => `  s${i}:\n    image: nginx\n    logging: *log\n`,
      ).join("");
    let aliasDiags: InstanceType<typeof Diagnostic>[] | null = null;
    let aliasError: unknown = null;
    try {
      aliasDiags = diagnosticProvider.validateText(fakeDoc(manyAliases));
    } catch (error) {
      aliasError = error;
    }
    expect(aliasError).toBeNull();
    expect(aliasDiags && aliasDiags, messages(aliasDiags ?? [])).toHaveLength(
      0,
    );
  });

  test("alias budget exceeded -> one explicit diagnostic (not a throw)", () => {
    const aliasBomb =
      "x-a: &a v\nservices:\n  w:\n    image: nginx\n    labels:\n" +
      Array.from({ length: 11000 }, (_, i) => `      k${i}: *a`).join("\n") +
      "\n";
    const bombDiags = diagnosticProvider.validateText(fakeDoc(aliasBomb));
    expect(bombDiags).toHaveLength(1);
    expect(bombDiags[0].message).toMatch(/Cannot validate/);
  });

  test("diagnosticProvider.validateDocument: unexpected failure does not escape", () => {
    // A YAML syntax error makes diagnosticProvider.validateText() call positionAt(), which fails here.
    const throwingDoc = fakeDoc(invalidYaml, {
      positionAt: () => {
        throw new Error("boom");
      },
    });
    storedDiagnostics.set("/proj/compose.yaml", [
      new Diagnostic(
        new Range(new Position(0, 0), new Position(0, 1)),
        "stale",
      ),
    ]);
    let escaped: unknown = null;
    try {
      diagnosticProvider.validateDocument(throwingDoc);
    } catch (error) {
      escaped = error;
    }
    expect(escaped).toBeNull();
  });

  test("diagnosticProvider.validateDocument: unexpected failure clears stale diagnostics", () => {
    expect(storedDiagnostics.has("/proj/compose.yaml")).toBe(false);
  });

  test("!override / !reset -> 0 diagnostics", () => {
    const tagged = `services:
  web:
    image: nginx
    ports: !override
      - "80:80"
    environment: !reset null
    volumes:
      - !reset "./a:/a"
      - ./b:/b
`;
    const taggedDiags = diagnosticProvider.validateText(fakeDoc(tagged));
    expect(taggedDiags, messages(taggedDiags)).toHaveLength(0);
  });

  test("!override does not hide a real error", () => {
    const overrideBad = diagnosticProvider.validateText(
      fakeDoc("services:\n  web:\n    image: nginx\n    ports: !override 12\n"),
    );
    expect(overrideBad).toHaveLength(1);
    expect(overrideBad[0].range.start.line).toBe(3);
  });

  test("empty file -> 0 diagnostics", () => {
    expect(diagnosticProvider.validateText(fakeDoc(""))).toHaveLength(0);
  });

  test("comment-only file -> 0 diagnostics", () => {
    expect(
      diagnosticProvider.validateText(fakeDoc("# nothing here yet\n")),
    ).toHaveLength(0);
  });

  test("bad depends_on condition -> exactly 1 diagnostic", () => {
    const badCondition =
      "services:\n  web:\n    image: nginx\n    depends_on:\n      db:\n        condition: service_ready\n  db:\n    image: postgres\n";
    const conditionDiags = diagnosticProvider.validateText(
      fakeDoc(badCondition),
    );
    expect(conditionDiags, messages(conditionDiags)).toHaveLength(1);
  });

  test("bad depends_on condition -> allowed values listed, on the value line", () => {
    const badCondition =
      "services:\n  web:\n    image: nginx\n    depends_on:\n      db:\n        condition: service_ready\n  db:\n    image: postgres\n";
    const conditionDiags = diagnosticProvider.validateText(
      fakeDoc(badCondition),
    );
    expect(conditionDiags).toHaveLength(1);
    expect(conditionDiags[0].message).toMatch(/service_healthy/);
    expect(conditionDiags[0].range.start.line).toBe(5);
  });

  test("ports: 12 -> a type diagnostic is kept", () => {
    const badPorts = diagnosticProvider.validateText(
      fakeDoc("services:\n  web:\n    image: nginx\n    ports: 12\n"),
    );
    expect(badPorts.length, messages(badPorts)).toBeGreaterThanOrEqual(1);
    expect(
      badPorts.every((d: InstanceType<typeof Diagnostic>) =>
        /must be/.test(d.message),
      ),
    ).toBe(true);
  });

  test("activation with no cached schema -> no WARN/ERROR in the log", () => {
    expect(
      activationLog.some((l) => /\[(WARN|ERROR)\]/.test(l)),
      activationLog.join("\n"),
    ).toBe(false);
  });

  test("activation logs which schema is used", () => {
    expect(activationLog.some((l) => /Using the bundled schema/.test(l))).toBe(
      true,
    );
  });

  test("version: -> exactly 1 Warning diagnostic, deprecated, on line 1", () => {
    const withVersion = 'version: "3.9"\n' + SAMPLE_EXTENSION;
    const versionDiags = diagnosticProvider.validateText(fakeDoc(withVersion));
    expect(versionDiags, messages(versionDiags)).toHaveLength(1);
    expect(versionDiags[0].severity).toBe(1);
    expect(versionDiags[0].range.start.line).toBe(0);
    expect(versionDiags[0].range.end.character).toBe("version".length);
    expect(versionDiags[0].tags?.[0]).toBe(2);
  });

  test("version: -> message says obsolete", () => {
    const withVersion = 'version: "3.9"\n' + SAMPLE_EXTENSION;
    const versionDiags = diagnosticProvider.validateText(fakeDoc(withVersion));
    expect(versionDiags[0].message).toMatch(/obsolete/);
  });

  test("version: + real error -> warning first, error kept", () => {
    const versionAndError = diagnosticProvider.validateText(
      fakeDoc('version: "3"\n' + badUnknownProp),
    );
    expect(versionAndError, messages(versionAndError)).toHaveLength(2);
    expect(versionAndError[0].severity).toBe(1);
    expect(versionAndError[1].severity).toBe(0);
  });

  test("warnObsoleteVersion=false -> no diagnostic", () => {
    const withVersion = 'version: "3.9"\n' + SAMPLE_EXTENSION;
    settings.warnObsoleteVersion = false;
    try {
      expect(
        diagnosticProvider.validateText(fakeDoc(withVersion)),
      ).toHaveLength(0);
    } finally {
      delete settings.warnObsoleteVersion;
    }
  });

  test('nested "version" keys are not flagged', () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(
        'services:\n  web:\n    image: nginx\n    labels:\n      version: "1"\n',
      ),
    );
    expect(diags).toHaveLength(0);
  });

  test(".yml: not a compose file by default", () => {
    expect(isComposeDocument(ymlDoc(SAMPLE_EXTENSION))).toBeNull();
  });

  test(".yml: compose file with includeYml", () => {
    settings.includeYml = true;
    try {
      expect(isComposeDocument(ymlDoc(SAMPLE_EXTENSION))).not.toBeNull();
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: compose.prod.yml and docker-compose-dev.yml match with includeYml", () => {
    settings.includeYml = true;
    try {
      const matched = [
        "/p/compose.prod.yml",
        "/p/docker-compose-dev.yml",
        "/p/compose.yml",
      ].every(
        (f) =>
          isComposeDocument(ymlDoc(SAMPLE_EXTENSION, { fileName: f })) !== null,
      );
      expect(matched).toBe(true);
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: composer.yml and other.yml still rejected", () => {
    settings.includeYml = true;
    try {
      const rejected = [
        "/p/composer.yml",
        "/p/other.yml",
        "/p/composes.yml",
      ].every(
        (f) =>
          isComposeDocument(ymlDoc(SAMPLE_EXTENSION, { fileName: f })) === null,
      );
      expect(rejected).toBe(true);
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: validated with includeYml", () => {
    settings.includeYml = true;
    try {
      diagnosticProvider.validateDocument(ymlDoc(badUnknownProp));
      expect(
        storedDiagnostics.get("/proj/docker-compose.yml") ?? [],
      ).not.toHaveLength(0);
    } finally {
      delete settings.includeYml;
      storedDiagnostics.delete("/proj/docker-compose.yml");
    }
  });

  test("includeYml on -> open .yml document validated", () => {
    const openYml = ymlDoc(badUnknownProp);
    textDocuments.push(openYml);
    storedDiagnostics.delete("/proj/docker-compose.yml");
    settings.includeYml = true;
    configChange("dockerComposeSyntax.includeYml");
    expect(
      storedDiagnostics.get("/proj/docker-compose.yml") ?? [],
    ).not.toHaveLength(0);
  });

  test("includeYml off -> its diagnostics cleared", () => {
    settings.includeYml = false;
    configChange("dockerComposeSyntax.includeYml");
    expect(storedDiagnostics.has("/proj/docker-compose.yml")).toBe(false);
    textDocuments.length = 0;
  });

  test("hover on a .yml file: nothing without includeYml", () => {
    const hoverText = "services:\n  web:\n    image: nginx\n";
    const hoverDoc = (extra: Record<string, unknown>) =>
      ymlDoc(
        hoverText,
        Object.assign(
          { version: 1, offsetAt: () => hoverText.indexOf("image") + 1 },
          extra,
        ),
      );
    const at = new Position(2, 5);
    expect(
      hoverProvider.provideHover(
        hoverDoc({}),
        at as unknown as Parameters<typeof hoverProvider.provideHover>[1],
      ),
    ).toBeNull();
  });

  test("hover on a .yml file: works with includeYml", () => {
    const hoverText = "services:\n  web:\n    image: nginx\n";
    const hoverDoc = {
      ...ymlDoc(hoverText, {
        version: 1,
        offsetAt: () => hoverText.indexOf("image") + 1,
      }),
    };
    hoverDoc.uri = {
      fsPath: "/proj/docker-compose.yml",
      scheme: "file",
      toString: () => "file:///proj/docker-compose.yml",
    } as unknown as typeof hoverDoc.uri;
    settings.includeYml = true;
    try {
      expect(
        hoverProvider.provideHover(
          hoverDoc,
          new Position(2, 5) as unknown as Parameters<
            typeof hoverProvider.provideHover
          >[1],
        ),
      ).not.toBeNull();
    } finally {
      delete settings.includeYml;
    }
  });

  test("selector lists the .yml globs (language yaml)", () => {
    const selector = composeSelector() as Array<{
      language?: string;
      pattern?: string;
    }>;
    expect(
      selector.some(
        (e) => e.language === "yaml" && e.pattern === "**/docker-compose.yml",
      ),
    ).toBe(true);
  });

  test("invalid YAML -> at least 1 diagnostic saying Invalid YAML", () => {
    const yamlDiags = diagnosticProvider.validateText(fakeDoc(invalidYaml));
    expect(yamlDiags.length, messages(yamlDiags)).toBeGreaterThanOrEqual(1);
    expect(
      yamlDiags.every((d: InstanceType<typeof Diagnostic>) =>
        /Invalid YAML/.test(d.message),
      ),
    ).toBe(true);
  });

  test("merge keys -> 0 diagnostics", () => {
    // YAML merge keys (<<: *anchor) are common in Compose files and must be
    // resolved, not surfaced as an ordinary "<<" key that fails the schema.
    const mergeSample = `x-default: &default
  restart: unless-stopped
services:
  web:
    <<: *default
    image: nginx
`;
    const mergeDiags = diagnosticProvider.validateText(fakeDoc(mergeSample));
    expect(mergeDiags, messages(mergeDiags)).toHaveLength(0);
  });

  test("empty logging value -> single error, no unevaluated cascade", () => {
    // One broken property inside a service must not cascade into bogus
    // "unevaluated properties" errors for its siblings (ajv drops the property
    // evaluations of the failed allOf branch; see filterAjvErrors). An empty
    // `logging:` value — a YAML null where the schema wants an object — is the
    // real-world trigger.
    const cascadeSample = `services:
  web:
    image: nginx
    hostname: web
    volumes:
      - /data
    environment:
      TZ: UTC
    labels:
      stack: utility
    logging:
`;
    const cascadeDiags = diagnosticProvider.validateText(
      fakeDoc(cascadeSample),
    );
    expect(cascadeDiags).toHaveLength(1);
    expect(cascadeDiags[0].message).not.toMatch(/unevaluated/);
    expect(cascadeDiags[0].message).toMatch(/object/);
  });

  test("empty logging value -> squiggle on the logging key", () => {
    const cascadeSample = `services:
  web:
    image: nginx
    hostname: web
    volumes:
      - /data
    environment:
      TZ: UTC
    labels:
      stack: utility
    logging:
`;
    const cascadeDiags = diagnosticProvider.validateText(
      fakeDoc(cascadeSample),
    );
    const loggingLine = cascadeSample
      .split("\n")
      .findIndex((l) => l.trim() === "logging:");
    expect(cascadeDiags[0].range.start.line).toBe(loggingLine);
    expect(cascadeDiags[0].range.start.character).toBe(4);
  });

  test("multibyte -> yaml syntax error found and positioned on the tab line (utf-16 offsets)", () => {
    // Multibyte content: the `yaml` package reports offsets in UTF-16 code
    // units, matching document.positionAt. The three emoji on the image line
    // shift every following offset by 3 UTF-16 units, so a code-point-based
    // implementation would point the tab-error squiggle at the wrong line.
    const emojiYamlError = 'services:\n  web:\n    image: "😀😀😀"\n\tbad: x\n';
    const emojiDiags = diagnosticProvider.validateText(fakeDoc(emojiYamlError));
    expect(emojiDiags.length, messages(emojiDiags)).toBeGreaterThanOrEqual(1);
    expect(emojiDiags[0].range.start.line).toBe(3);
    expect(emojiDiags[0].range.start.character).toBe(0);
  });

  test("oversize in bytes -> validation skipped (nothing reported)", () => {
    // The 2 MB skip guard measures real UTF-8 bytes: this document is under
    // 2,000,000 UTF-16 code units but its emoji push it over 2,000,000 bytes,
    // so diagnosticProvider.validateDocument must skip it even though the YAML is invalid.
    storedDiagnostics.clear();
    const bigText =
      "servicesz:\n  web:\n    image: " + "😀".repeat(700000) + "\n";
    storedDiagnostics.set("/proj/big.yaml", [
      new Diagnostic(
        new Range(new Position(0, 0), new Position(0, 1)),
        "stale",
      ),
    ]);
    diagnosticProvider.validateDocument(
      fakeDoc(bigText, {
        uri: fileUri("/proj/big.yaml"),
        fileName: "/proj/big.yaml",
      }),
    );
    expect(
      storedDiagnostics.has("/proj/big.yaml"),
      `utf-16 length ${bigText.length}, utf-8 bytes ${Buffer.byteLength(bigText, "utf8")}`,
    ).toBe(false);
  });

  test("small document -> diagnostics still reported", () => {
    diagnosticProvider.validateDocument(
      fakeDoc(badTopKey, {
        uri: fileUri("/proj/small.yaml"),
        fileName: "/proj/small.yaml",
      }),
    );
    expect(storedDiagnostics.get("/proj/small.yaml") || []).not.toHaveLength(0);
  });

  test("git diff view (scheme git) -> not validated", () => {
    storedDiagnostics.clear();
    diagnosticProvider.validateDocument(
      fakeDoc(badTopKey, {
        uri: fileUri("/proj/compose.yaml", "git"),
        fileName: "/proj/compose.yaml",
      }),
    );
    expect(storedDiagnostics.has("/proj/compose.yaml")).toBe(false);
  });

  test("scheme file -> validated", () => {
    storedDiagnostics.clear();
    diagnosticProvider.validateDocument(
      fakeDoc(badTopKey, {
        uri: fileUri("/proj/compose.yaml"),
        fileName: "/proj/compose.yaml",
      }),
    );
    expect(storedDiagnostics.get("/proj/compose.yaml") || []).not.toHaveLength(
      0,
    );
  });

  test(".j2 template -> not validated, stale diagnostics dropped", () => {
    // Jinja templates (.j2) are highlighted but not valid YAML: never
    // validated, and stale diagnostics are dropped.
    storedDiagnostics.clear();
    storedDiagnostics.set("/proj/compose.prod.yaml.j2", [
      new Diagnostic(
        new Range(new Position(0, 0), new Position(0, 1)),
        "stale",
      ),
    ]);
    diagnosticProvider.validateDocument(
      fakeDoc(badTopKey, {
        uri: fileUri("/proj/compose.prod.yaml.j2"),
        fileName: "/proj/compose.prod.yaml.j2",
      }),
    );
    expect(storedDiagnostics.has("/proj/compose.prod.yaml.j2")).toBe(false);
  });

  test("broken cached schema -> bundled schema used, cache cleared, user warned once", () => {
    // A cached schema that no longer compiles is discarded (with a warning)
    // and the bundled schema is used instead.
    let cachedSchema: string | undefined = JSON.stringify({
      type: "object",
      properties: { a: { type: "no-such-type" } },
    });

    schemaProvider.loadValidator({
      asAbsolutePath: (p: string) => path.join(repo, p),
      globalState: {
        get: () => cachedSchema,
        update: (_key: string, value: string | undefined) => {
          cachedSchema = value;
          return Promise.resolve();
        },
      },
    } as unknown as Parameters<typeof schemaProvider.loadValidator>[0]);
    expect(schemaProvider.getValidator()).not.toBeNull();
    expect(
      (
        schemaProvider.getSchema()?.properties as
          Record<string, unknown> | undefined
      )?.services,
    ).toBeDefined();
    expect(cachedSchema).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });

  test("isComposeDocument: docker-compose language id", () => {
    expect(isComposeDocument(fakeDoc(SAMPLE_EXTENSION))).not.toBeNull();
  });

  test("isComposeDocument: yaml language but compose file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/docker-compose.override.yaml",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: yaml language, .j2 template file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/compose.prod.yaml.j2",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: .yml files are not matched (yaml-only recognition)", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/docker-compose.yml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: yaml language, compose.dev.yaml file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "compose.dev.yaml",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: composer.yaml is not a compose file", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/composer.yaml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: unrelated yaml file rejected", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/pipeline.yml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: unrelated language and file name rejected", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "json",
          fileName: "/a/b/data.json",
        }),
      ),
    ).toBeNull();
  });

  test("package.json filenamePatterns == COMPOSE_FILE_GLOBS", () => {
    // The globs are duplicated in package.json (which cannot import TS): they
    // must stay in sync with COMPOSE_FILE_GLOBS.
    const filenamePatterns: string[] =
      manifest.contributes.languages[0].filenamePatterns;
    expect([...filenamePatterns].sort()).toEqual(
      [...COMPOSE_FILE_GLOBS].sort(),
    );
  });

  test("package.json yamlValidation globs == COMPOSE_FILE_GLOBS without .j2", () => {
    // (templates are not validated)
    const fileMatch: string[] =
      manifest.contributes.yamlValidation[0].fileMatch;
    expect([...fileMatch].sort()).toEqual(
      COMPOSE_FILE_GLOBS.filter((g: string) => !g.endsWith(".j2")).sort(),
    );
  });

  test("every glob, instantiated, matches COMPOSE_FILENAME_PATTERN", () => {
    expect(
      COMPOSE_FILE_GLOBS.every((g: string) =>
        COMPOSE_FILENAME_PATTERN.test(
          g.replace("**/", "").replace("*", "prod"),
        ),
      ),
    ).toBe(true);
  });
});

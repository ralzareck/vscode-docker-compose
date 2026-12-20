/**
 * Tests for schema validation diagnostics (DiagnosticProvider.validateText /
 * validateDocument): valid and invalid documents, YAML-syntax error mapping,
 * ajv error placement (!override/!reset tags, merge keys, no unevaluated
 * cascades), severity/range checks and the skip guards (URI scheme, .j2
 * templates, size limit).
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode; the
 * real bundled schema is loaded through SchemaProvider so $ref resolution,
 * enum values and the filterAjvErrors pipeline are exercised end to end.
 * Extension activation/wiring lives in extension.test.ts, document
 * recognition in recognition.test.ts.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { SAMPLE_EXTENSION } from "@test/samples";
import { fakeDoc, fileUri } from "@test/stub";
import {
  Diagnostic,
  Position,
  Range,
  settings,
  storedDiagnostics,
} from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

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
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

// Diagnostics need a loaded schema; the provider reads it from the
// SchemaProvider singleton, so load it there (no activation required —
// validateText()/validateDocument() are exercised directly).
const schemaProvider = SchemaProvider.getInstance();

beforeAll(() => {
  schemaProvider.loadValidator(
    context as unknown as Parameters<typeof schemaProvider.loadValidator>[0],
  );
});

describe("diagnostics", () => {
  const diagnosticProvider = DiagnosticProvider.getInstance();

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
});

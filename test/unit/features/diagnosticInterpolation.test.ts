/**
 * Tests for diagnostics on compose files using `${VAR}` interpolation
 * (lib/template/interpolation.ts + lib/template/prepare.ts +
 * DiagnosticProvider): docker compose substitutes variables before applying
 * the schema, so validation must not report type errors on `${VAR}` values,
 * while the `$$` escape produces no span at all, and real errors elsewhere
 * in the document are still reported. Uses the real bundled schema end to
 * end.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { getTemplateSpans } from "@src/lib/yaml/yamlDocs";
import { JINJA_LANGUAGE_ID } from "@src/lib/constants";
import { fakeDoc, fileUri } from "@test/stub";
import { Diagnostic } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

const messages = (diags: InstanceType<typeof Diagnostic>[]): string =>
  JSON.stringify(diags.map((d) => d.message));

const context = {
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

const schemaProvider = SchemaProvider.getInstance();
const diagnosticProvider = DiagnosticProvider.getInstance();

beforeAll(() => {
  schemaProvider.loadValidator(
    context as unknown as Parameters<typeof schemaProvider.loadValidator>[0],
  );
});

describe("diagnostics on ${VAR} interpolation (plain mode)", () => {
  test("interpolated integer value -> 0 diagnostics", () => {
    const text =
      "services:\n  web:\n    image: nginx\n    deploy:\n      replicas: ${COUNT}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 1 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("control: a literal value in an enum field still errors", () => {
    // `condition` is a strict enum in the bundled schema, so a literal
    // invalid value is reported: the 0-diagnostic results below come from
    // the span machinery, not from schema leniency.
    const text =
      "services:\n  web:\n    image: nginx\n    depends_on:\n      db:\n        condition: bogus\n  db:\n    image: postgres\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 2 }),
    );
    expect(diags.length, messages(diags)).toBeGreaterThan(0);
    expect(messages(diags)).toContain(
      "must be equal to one of the allowed values",
    );
  });

  test("interpolation with default value -> 0 diagnostics", () => {
    const text =
      "services:\n  web:\n    image: nginx\n    deploy:\n      replicas: ${COUNT:-3}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 3 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("interpolated enum value is suppressed (placeholder fails the enum)", () => {
    // With substitution the placeholder is a numeric string that fails the
    // `condition` enum, yet no diagnostic surfaces: the error range sits on
    // a template span and is filtered out.
    const text =
      "services:\n  web:\n    image: nginx\n    depends_on:\n      db:\n        condition: ${COND}\n  db:\n    image: postgres\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 4 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("interpolated string value -> 0 diagnostics", () => {
    const text = "services:\n  web:\n    image: ${REGISTRY}/app:${TAG}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 5 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("the $$ escape is not substituted: no span is created", () => {
    // `$$COUNT` is compose's escape for a literal `$COUNT`; the scanner must
    // skip it entirely (no template span -> nothing is masked). Note the
    // schema is too lenient to observe this via diagnostics.
    const text = "services:\n  web:\n    image: $$ESCAPED:${COUNT}\n";
    const doc = fakeDoc(text, {
      uri: fileUri("/proj/compose-escape.yaml"),
      languageId: "docker-compose",
      version: 6,
    });
    const spans = getTemplateSpans(doc);
    expect(spans, JSON.stringify(spans)).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("${COUNT}");
  });

  test("real errors outside interpolations are still reported", () => {
    const text =
      "services:\n  web:\n    image: nginx\n    enviroment:\n      - FOO=${BAR}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 7 }),
    );
    expect(diags, messages(diags)).toHaveLength(1);
    expect(diags[0].message).toContain("enviroment");
  });

  test("multi-document detection is unaffected by interpolations", () => {
    const text =
      "services:\n  web:\n    image: ${IMG}\n---\nservices:\n  db:\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 8 }),
    );
    expect(diags, messages(diags)).toHaveLength(1);
    expect(diags[0].message).toContain("multiple documents");
  });
});

describe("template spans for ${VAR} (shared machinery)", () => {
  test("getTemplateSpans reports interpolation spans for plain documents", () => {
    const text = "services:\n  web:\n    image: ${REGISTRY}/app\n";
    const plain = fakeDoc(text, {
      uri: fileUri("/proj/compose-vars.yaml"),
      languageId: "docker-compose",
      version: 21,
    });
    const spans = getTemplateSpans(plain);
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("${REGISTRY}");
  });

  test("jinja mode combines both span kinds", () => {
    const text = "services:\n  web:\n    image: {{ registry }}/app:${TAG}\n";
    const doc = fakeDoc(text, {
      uri: fileUri("/proj/compose-both.yaml"),
      languageId: JINJA_LANGUAGE_ID,
      version: 31,
    });
    const spans = getTemplateSpans(doc);
    expect(spans).toHaveLength(2);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("{{ registry }}");
    expect(text.slice(spans[1].start, spans[1].end)).toBe("${TAG}");
  });

  test("jinja + variables in jinja mode -> 0 diagnostics", () => {
    const text =
      "services:\n  web:\n    image: {{ registry }}/app:${TAG}\n    deploy:\n      replicas: ${COUNT}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 41 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });
});

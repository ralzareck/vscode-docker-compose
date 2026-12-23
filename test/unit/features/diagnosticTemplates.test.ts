/**
 * Tests for diagnostics on Jinja-templated compose files (the dedicated
 * `jinja-docker-compose` language mode + lib/template/jinja.ts +
 * DiagnosticProvider): templated values must not produce false schema or
 * syntax errors, while real errors in the same document are still reported,
 * and plain compose files keep the strict single-pass validation. Uses the
 * real bundled schema end to end.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { JINJA_LANGUAGE_ID } from "@src/lib/constants";
import { getTemplateSpans } from "@src/lib/yaml/yamlDocs";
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

beforeAll(() => {
  schemaProvider.loadValidator(
    context as unknown as Parameters<typeof schemaProvider.loadValidator>[0],
  );
});

describe("diagnostics on templated files", () => {
  const diagnosticProvider = DiagnosticProvider.getInstance();

  test("templated string values -> 0 diagnostics", () => {
    const text = "services:\n  web:\n    image: {{ registry }}/app:{{ tag }}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 1 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("templated integer values -> 0 diagnostics", () => {
    const text =
      "services:\n  web:\n    image: nginx\n    deploy:\n      replicas: {{ count }}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 11 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("templated enum values are suppressed (placeholder fails the enum)", () => {
    const text =
      "services:\n  web:\n    image: nginx\n    restart: {{ policy }}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 21 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("{% if %} / {% endif %} statement lines are skipped structurally", () => {
    const text =
      "services:\n" +
      "{% if with_db %}\n" +
      "  web:\n    image: nginx\n" +
      "{% endif %}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 31 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("a real error next to templated content is still reported", () => {
    const text =
      "services:\n  web:\n    image: {{ registry }}/app\n    imag: bad\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 41 }),
    );
    expect(diags.length, messages(diags)).toBeGreaterThanOrEqual(1);
    expect(diags[0].message).toContain("'imag'");
    const badLine = text.split("\n").findIndex((l) => l.includes("imag:"));
    expect(diags[0].range.start.line).toBe(badLine);
  });

  test("an unterminated template token does not surface a syntax error", () => {
    const text = "services:\n  web:\n    image: {{ oops\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 51 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("a syntax error OUTSIDE the template token is still reported", () => {
    const text =
      "services:\n  web:\n   - broken\n  [oops\n    image: {{ x }}\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: JINJA_LANGUAGE_ID, version: 61 }),
    );
    expect(diags.length, messages(diags)).toBeGreaterThanOrEqual(1);
    expect(diags[0].message).toMatch(/Invalid YAML/);
  });

  test("the same template in plain docker-compose mode is NOT tolerated", () => {
    const text = "services:\n  web:\n    image: {{ registry }}/app\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { languageId: "docker-compose", version: 71 }),
    );
    expect(diags.length, messages(diags)).toBeGreaterThanOrEqual(1);
    expect(diags[0].message).toMatch(/Invalid YAML/);
  });

  test("plain-mode collection key ({replicas: {{ count }}}) emits no process warning", () => {
    // `{{ count }}` parses as a flow mapping used as a key; converting the
    // document to JS would stringify the key and emit a Node "Keys with
    // collection values ..." process warning unless PARSE_DOCUMENT_OPTIONS
    // silences yaml's log. This pins the silence.
    const emitSpy = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});
    try {
      const text =
        "services:\n  web:\n    image: nginx\n    deploy:\n      replicas: {{ count }}\n";
      const diags = diagnosticProvider.validateText(
        fakeDoc(text, { languageId: "docker-compose", version: 81 }),
      );
      expect(diags.length, messages(diags)).toBeGreaterThanOrEqual(1);
      expect(emitSpy).not.toHaveBeenCalled();
    } finally {
      emitSpy.mockRestore();
    }
  });

  test("getTemplateSpans is empty for plain compose documents", () => {
    const text = "services:\n  web:\n    image: {{ registry }}/app\n";
    const plain = fakeDoc(text, {
      uri: fileUri("/proj/compose-plain.yaml"),
      languageId: "docker-compose",
      version: 81,
    });
    expect(getTemplateSpans(plain)).toEqual([]);
  });

  test("getTemplateSpans reports the spans of the cached jinja document", () => {
    const text = "services:\n  web:\n    image: {{ registry }}/app\n";
    const doc = fakeDoc(text, {
      uri: fileUri("/proj/compose-templates.yaml"),
      languageId: JINJA_LANGUAGE_ID,
      version: 91,
    });
    const spans = getTemplateSpans(doc);
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("{{ registry }}");
    // Stable across repeated reads of the same document version.
    expect(getTemplateSpans(doc)).toHaveLength(1);
  });
});

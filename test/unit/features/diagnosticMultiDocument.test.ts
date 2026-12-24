/**
 * Tests for the multi-document YAML guard in DiagnosticProvider: a stream
 * with more than one YAML document is rejected by `docker compose`, while
 * parseDocument() would silently validate only the first one — so the
 * provider reports a single error at the second document's marker and stops
 * the pipeline (no schema errors computed on a truncated view of the file).
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { fakeDoc, fileUri } from "@test/stub";
import { Diagnostic, storedDiagnostics } from "@test/mocks/vscode";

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

describe("diagnostics on multi-document files", () => {
  const diagnosticProvider = DiagnosticProvider.getInstance();

  test("two documents -> one error at the second --- and nothing else", () => {
    const text =
      "services:\n  web:\n    image: nginx\n---\nservices:\n  db:\n    image: postgres\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { version: 1 }),
    );
    expect(diags, messages(diags)).toHaveLength(1);
    expect(diags[0].severity).toBe(0); // DiagnosticSeverity.Error
    expect(diags[0].range.start.line).toBe(3);
    expect(diags[0].range.start.character).toBe(0);
    expect(diags[0].range.end.line).toBe(3);
    expect(diags[0].range.end.character).toBe(3);
    expect(diags[0].message).toMatch(/multiple documents are not supported/);
  });

  test("the pipeline stops: schema problems in either document are not reported", () => {
    // "environ" (typo) in doc 1 and an unknown property in doc 2 would both
    // fail schema validation — the single multi-document error replaces them.
    const text =
      "services:\n  web:\n    environ: [A=1]\n---\nservices:\n  db:\n    nosuchkey: true\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { version: 2 }),
    );
    expect(diags, messages(diags)).toHaveLength(1);
    expect(diags[0].message).toMatch(/multiple documents/);
    expect(diags[0].message).not.toMatch(/environ|nosuchkey/);
  });

  test("single document with a leading --- -> still validated normally", () => {
    const text = "---\nservices:\n  web:\n    image: nginx\n";
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { version: 3 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("indented --- inside a block scalar does not trigger the guard", () => {
    const text = [
      "services:",
      "  web:",
      "    image: nginx",
      "    command: |",
      "      ---",
      "      not a document",
    ].join("\n");
    const diags = diagnosticProvider.validateText(
      fakeDoc(text, { version: 4 }),
    );
    expect(diags, messages(diags)).toHaveLength(0);
  });

  test("validateDocument: fixing the file back to one document clears the error", () => {
    const uri = fileUri("/proj/multi-doc-compose.yaml");
    const bad = "services:\n  web:\n    image: nginx\n---\nfoo: bar\n";
    diagnosticProvider.validateDocument(fakeDoc(bad, { version: 5, uri }));
    expect(storedDiagnostics.get(uri.fsPath)).toHaveLength(1);
    const good = "services:\n  web:\n    image: nginx\n";
    diagnosticProvider.validateDocument(fakeDoc(good, { version: 6, uri }));
    expect(storedDiagnostics.get(uri.fsPath)).toHaveLength(0);
  });
});

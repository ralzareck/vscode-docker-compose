/**
 * Tests for the code action provider (quick fixes): the obsolete-`version`
 * warning gets a preferred "Remove obsolete 'version' key" fix that deletes
 * the whole line, and nothing else does.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode (whose
 * WorkspaceEdit records the edits so tests can inspect them); the real
 * bundled schema produces the warning, exactly as validation does.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { CodeActionProvider } from "@src/features/codeaction/codeActionProvider";
import { SAMPLE_EXTENSION } from "@test/samples";
import { fakeDoc } from "@test/stub";
import { Diagnostic, Range, WorkspaceEdit } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

// Documents with a top-level `version:` key at various positions, plus one
// without (the other diagnostics must not trigger the fix).
const versionFirst = 'version: "3.9"\n' + SAMPLE_EXTENSION;
const versionLast = "services:\n  web:\n    image: nginx\nversion: '3.9'";
const noVersion = SAMPLE_EXTENSION;

// Activation context good enough for loadValidator() to pick the bundled schema.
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

/** Minimal position stand-in used only to build test ranges. */
class PositionLike {
  line = 0;
  character = 0;
}

describe("code actions", () => {
  const diagnosticProvider = DiagnosticProvider.getInstance();
  const codeActionProvider = new CodeActionProvider();

  const actionsFor = (text: string, diagnostics: Diagnostic[]) =>
    codeActionProvider.provideCodeActions(
      fakeDoc(text),
      (diagnostics[0]?.range ??
        new Range(
          new PositionLike(),
          new PositionLike(),
        )) as unknown as Parameters<
        typeof codeActionProvider.provideCodeActions
      >[1],
      {
        diagnostics,
      } as unknown as Parameters<
        typeof codeActionProvider.provideCodeActions
      >[2],
    );

  test("version warning -> one preferred quick fix that deletes the line", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(versionFirst),
    ) as Diagnostic[];
    expect(diags).toHaveLength(1);
    const actions = actionsFor(versionFirst, diags);
    expect(actions).toHaveLength(1);
    expect(actions[0].title).toBe("Remove obsolete 'version' key");
    expect(actions[0].isPreferred).toBe(true);
    const edits = (actions[0].edit as unknown as WorkspaceEdit).get(
      fakeDoc(versionFirst).uri,
    );
    expect(edits).toHaveLength(1);
    expect(edits[0].newText).toBe("");
    // The whole line (line 0 plus its newline) is deleted.
    expect(edits[0].range.start.line).toBe(0);
    expect(edits[0].range.start.character).toBe(0);
    expect(edits[0].range.end.line).toBe(1);
    expect(edits[0].range.end.character).toBe(0);
  });

  test("version on the last line -> fix deletes up to the end of the line", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(versionLast),
    ) as Diagnostic[];
    expect(diags).toHaveLength(1);
    const actions = actionsFor(versionLast, diags);
    expect(actions).toHaveLength(1);
    const edits = (actions[0].edit as unknown as WorkspaceEdit).get(
      fakeDoc(versionLast).uri,
    );
    expect(edits).toHaveLength(1);
    expect(edits[0].range.start.line).toBe(3);
    expect(edits[0].range.end.line).toBe(3);
    // No trailing newline exists: the range ends at the line's last character.
    expect(edits[0].range.end.character).toBe('version: "3.9"'.length);
  });

  test("no version warning -> no code actions", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(noVersion),
    ) as Diagnostic[];
    expect(actionsFor(noVersion, diags)).toHaveLength(0);
  });

  test("same message from another source -> no code actions", () => {
    const foreign = new Diagnostic(
      new Range(new PositionLike(), new PositionLike()),
      "'version' is obsolete: Docker Compose ignores it and prints a warning. Remove it.",
    );
    expect(actionsFor(versionFirst, [foreign])).toHaveLength(0);
  });

  test("unrelated diagnostic from this extension -> no code actions", () => {
    const badType = SAMPLE_EXTENSION.replace(
      "      replicas: 3",
      "      replicas: true",
    );
    const diags = diagnosticProvider.validateText(
      fakeDoc(badType),
    ) as Diagnostic[];
    expect(diags.length).toBeGreaterThanOrEqual(1);
    expect(actionsFor(badType, diags)).toHaveLength(0);
  });
});

/**
 * Tests for the code action provider (quick fixes):
 * - the obsolete-`version` warning gets a preferred "Remove obsolete 'version'
 *   key" fix that deletes the whole line;
 * - an unknown-property diagnostic gets a "Rename to '...'" fix when a
 *   schema-known name is close enough to be a typo of it (Levenshtein
 *   distance); nothing else offers fixes.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode (whose
 * WorkspaceEdit records the edits so tests can inspect them); the real
 * bundled schema produces the diagnostics, exactly as validation does.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { CodeActionProvider } from "@src/features/codeaction/codeActionProvider";
import { SAMPLE_EXTENSION } from "@test/samples";
import { fakeDoc } from "@test/stub";
import { Diagnostic, Range, TextEdit, WorkspaceEdit } from "@test/mocks/vscode";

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

// A service with a one-edit typo of the `environment` key: the schema rejects
// it with a "must NOT have ... properties: 'enviroment'" diagnostic and the
// Levenshtein distance to `environment` is 1.
const typoService = `services:\n  web:\n    enviroment: prod\n    image: nginx\n`;
const typoServiceQuoted = `services:\n  web:\n    "enviroment": prod\n    image: nginx\n`;
const typoServiceSingleQuoted = `services:\n  web:\n    'enviroment': prod\n    image: nginx\n`;
// Ten characters that match nothing within the length-based threshold.
const noSuggestionService = `services:\n  web:\n    zzzzzzzzzz: prod\n    image: nginx\n`;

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
  const codeActionProvider = new CodeActionProvider(schemaProvider);

  /** The diagnostic whose message matches the given substring. */
  const diagWith = (diags: Diagnostic[], needle: string): Diagnostic => {
    const found = diags.find((d) => d.message.includes(needle));
    expect(found, `no diagnostic containing "${needle}"`).toBeDefined();
    return found as Diagnostic;
  };

  /** The WorkspaceEdit entries recorded for an action. */
  const editsOf = (text: string, action: { edit?: unknown }): TextEdit[] =>
    (action.edit as WorkspaceEdit).get(fakeDoc(text).uri);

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

  test("a one-edit typo key -> one 'Rename to' quick fix replacing the key", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(typoService),
    ) as Diagnostic[];
    const actions = actionsFor(typoService, [diagWith(diags, "must NOT have")]);
    expect(actions).toHaveLength(1);
    expect(actions[0].title).toBe("Rename to 'environment'");
    const edits = editsOf(typoService, actions[0]);
    expect(edits).toHaveLength(1);
    // The replacement covers exactly the offending key token.
    expect(edits[0].range.start.line).toBe(2);
    expect(edits[0].range.end.line).toBe(2);
    expect(edits[0].range.start.character).toBe(4);
    expect(edits[0].range.end.character).toBe(4 + "enviroment".length);
    expect(edits[0].newText).toBe("environment");
  });

  test("a double-quoted typo key keeps the quoting style", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(typoServiceQuoted),
    ) as Diagnostic[];
    const actions = actionsFor(typoServiceQuoted, [
      diagWith(diags, "must NOT have"),
    ]);
    expect(actions).toHaveLength(1);
    expect(actions[0].title).toBe("Rename to 'environment'");
    const edits = editsOf(typoServiceQuoted, actions[0]);
    expect(edits).toHaveLength(1);
    expect(edits[0].newText).toBe('"environment"');
  });

  test("a single-quoted typo key keeps the quoting style", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(typoServiceSingleQuoted),
    ) as Diagnostic[];
    const actions = actionsFor(typoServiceSingleQuoted, [
      diagWith(diags, "must NOT have"),
    ]);
    expect(actions).toHaveLength(1);
    const edits = editsOf(typoServiceSingleQuoted, actions[0]);
    expect(edits).toHaveLength(1);
    expect(edits[0].newText).toBe("'environment'");
  });

  test("an unknown key with no close schema name -> no code actions", () => {
    const diags = diagnosticProvider.validateText(
      fakeDoc(noSuggestionService),
    ) as Diagnostic[];
    const unknown = diagWith(diags, "must NOT have");
    expect(actionsFor(noSuggestionService, [unknown])).toHaveLength(0);
  });

  test("an unknown-property message from another source -> no code actions", () => {
    const foreign = new Diagnostic(
      new Range(new PositionLike(), new PositionLike()),
      "must NOT have additional properties: 'enviroment'",
    );
    expect(actionsFor(typoService, [foreign])).toHaveLength(0);
  });
});

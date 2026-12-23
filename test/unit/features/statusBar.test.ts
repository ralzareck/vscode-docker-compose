/**
 * Tests for the editor-scoped status bar (#74) and the language-mode-switch
 * re-validation contract (#73):
 *
 * - both status bar items are hidden until a compose document is the active
 *   editor, and hidden again when focus moves to a non-compose file;
 * - focusing a compose document re-validates it (defense in depth for #73);
 * - switching a document's language mode re-validates with the new mode. VS
 *   Code fires no dedicated language-change event
 *   (microsoft/vscode#110491); on the extension host a mode change is
 *   delivered as close + open (extHostDocuments.$acceptModelLanguageChanged:
 *   "Treat a language change as a remove + add"), which this file pins so a
 *   platform change cannot silently break mode-switch re-validation.
 *
 * Runs the real activate() against the shared vscode mock; this file keeps
 * its own module registry, so the schema/diagnostic state starts fresh (the
 * extension.test.ts singleton is mutated by its own tests and must not be
 * reused here).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { activate } from "@src/extension";
import {
  closeDocumentListeners,
  openDocumentListeners,
  setActiveTextEditor,
  statusBarItems,
  storedDiagnostics,
} from "@test/mocks/vscode";
import { Diagnostic } from "@test/mocks/vscode";
import { fakeDoc, fileUri } from "@test/stub";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

const context = {
  subscriptions: [] as unknown[],
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

beforeAll(() => {
  activate(context as unknown as Parameters<typeof activate>[0]);
});

const messages = (diags: InstanceType<typeof Diagnostic>[]): string =>
  JSON.stringify(diags.map((d) => d.message));

describe("status bar is scoped to the active editor", () => {
  test("both items are hidden right after activation (no editor focused)", () => {
    expect(statusBarItems).toHaveLength(2);
    expect(statusBarItems[0]?.visible).toBe(false);
    expect(statusBarItems[1]?.visible).toBe(false);
  });

  test("focusing a compose document shows both items", () => {
    setActiveTextEditor({
      document: fakeDoc("services:\n  web:\n    image: nginx\n"),
    });
    expect(statusBarItems[0]?.visible).toBe(true);
    expect(statusBarItems[1]?.visible).toBe(true);
    setActiveTextEditor(undefined);
  });

  test("focusing a non-compose document hides both items but keeps the text", () => {
    // The file name/uri must be non-compose too: recognition falls back to
    // the compose file-name globs when the languageId does not match.
    setActiveTextEditor({
      document: fakeDoc("print('hello')\n", {
        languageId: "python",
        fileName: "/proj/main.py",
        uri: fileUri("/proj/main.py"),
      }),
    });
    expect(statusBarItems[0]?.visible).toBe(false);
    expect(statusBarItems[1]?.visible).toBe(false);
    // The schema is still loaded: text/tooltip persist so re-focusing a
    // compose file restores the items without touching the schema again.
    expect(statusBarItems[0]?.text).toContain("compose-spec:");
    expect(statusBarItems[1]?.text).toBe("$(json)");
    setActiveTextEditor(undefined);
  });
});

describe("focusing a compose document re-validates it", () => {
  test("diagnostics are recomputed for the newly focused document", () => {
    const doc = fakeDoc("services:\n  web:\n    unknownKey: true\n", {
      fileName: "/proj/unknown.yaml",
      uri: fileUri("/proj/unknown.yaml"),
    });
    storedDiagnostics.delete(doc.uri.fsPath);
    setActiveTextEditor({ document: doc });
    const diags = storedDiagnostics.get(doc.uri.fsPath) ?? [];
    expect(diags.length, messages(diags)).toBeGreaterThan(0);
    expect(messages(diags)).toContain("unknownKey");
    setActiveTextEditor(undefined);
  });
});

describe("language-mode switches re-validate (close + open contract)", () => {
  test("plain compose mode rejects the template, jinja mode accepts it", () => {
    const doc = fakeDoc(
      "services:\n  web:\n    image: nginx\n    deploy:\n      replicas: {{ count }}\n",
      { fileName: "/proj/mode.yaml", uri: fileUri("/proj/mode.yaml") },
    );
    // Open in the plain docker-compose mode: {{ starts a flow mapping, so
    // the YAML parse fails and the parse error is reported.
    openDocumentListeners.forEach((listener) => listener(doc));
    const before = storedDiagnostics.get(doc.uri.fsPath) ?? [];
    expect(before.length, messages(before)).toBeGreaterThan(0);

    // The user switches the language mode. VS Code delivers this as
    // close + open (no dedicated languageId-change event), so fire the
    // handlers in that order after mutating the languageId (readonly in the
    // public type, but exactly what VS Code mutates internally).
    (doc as unknown as { languageId: string }).languageId =
      "jinja-docker-compose";
    closeDocumentListeners.forEach((listener) => listener(doc));
    expect(storedDiagnostics.has(doc.uri.fsPath)).toBe(false);

    openDocumentListeners.forEach((listener) => listener(doc));
    const after = storedDiagnostics.get(doc.uri.fsPath) ?? [];
    expect(after, messages(after)).toHaveLength(0);
  });
});

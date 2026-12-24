/**
 * Tests for the compose cross-reference rename provider (F2 on a service /
 * network / volume / config / secret name — definition or reference —
 * renames every occurrence in the document). Uses the real YAML AST via the
 * shared cache; the vscode API is stubbed by the shared mock in
 * @test/mocks/vscode.
 */
import { describe, expect, test, vi } from "vitest";
import type { TextDocument } from "vscode";

import { RenameProvider } from "@src/features/rename/renameProvider";
import { fakeDoc, fileUri } from "@test/stub";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

let docCounter = 0;

/** A fake document with a unique URI per call (the AST cache is URI-keyed). */
const doc = (text: string, languageId?: string): TextDocument =>
  fakeDoc(text, {
    version: 1,
    languageId: languageId ?? "docker-compose",
    uri: fileUri(
      `/proj/rename-${++docCounter}${languageId ? "-jinja" : ""}.yaml`,
    ),
  });

const REFS_TEXT = `services:
  web:
    depends_on:
      - db
      - "cache"
    networks: [frontend]
    volumes:
      - dbdata:/var/lib/mysql
  db:
    image: postgres
  cache:
    image: redis
networks:
  frontend: {}
volumes:
  dbdata: {}
`;

const offsetOf = (text: string, needle: string, within = 0): number => {
  const index = text.indexOf(needle);
  expect(
    index,
    `fixture must contain ${JSON.stringify(needle)}`,
  ).toBeGreaterThanOrEqual(0);
  return index + within;
};

/** The text an edit range covers, via the document's offset math. */
const covered = (
  document: TextDocument,
  range: { start: unknown; end: unknown } | null | undefined,
): string => {
  if (!range) {
    return "";
  }
  const at = (position: unknown) =>
    document.offsetAt(position as Parameters<typeof document.offsetAt>[0]);
  return document.getText().slice(at(range.start), at(range.end));
};

/** [covered text, replacement] for every edit recorded for the document. */
const editSummaries = (
  document: TextDocument,
  edit: {
    get(uri: unknown): Array<{ range: unknown; newText: string }>;
  } | null,
): Array<[string, string]> =>
  (edit?.get(document.uri) ?? []).map((e) => [
    covered(document, e.range as { start: unknown; end: unknown }),
    e.newText,
  ]);

describe("rename: prepareRename", () => {
  const provider = new RenameProvider();

  test("on a definition key: range covers the name, placeholder is the name", () => {
    const document = doc(REFS_TEXT);
    const prepared = provider.prepareRename(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "  db:", 2)),
    );
    expect(prepared?.placeholder).toBe("db");
    expect(covered(document, prepared?.range)).toBe("db");
  });

  test("on a reference: same name token as placeholder", () => {
    const document = doc(REFS_TEXT);
    const prepared = provider.prepareRename(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "- db", 3)),
    );
    expect(prepared?.placeholder).toBe("db");
    expect(covered(document, prepared?.range)).toBe("db");
  });

  test("the implicit default network is not renameable", () => {
    const text =
      "services:\n  web:\n    networks: [default]\nnetworks:\n  default: {}\n";
    const document = doc(text);
    const prepared = provider.prepareRename(
      document,
      document.positionAt(offsetOf(text, "default", 1)),
    );
    expect(prepared).toBeNull();
  });

  test("cursors on non-renameable positions return null", () => {
    const document = doc(REFS_TEXT);
    expect(
      provider.prepareRename(
        document,
        document.positionAt(offsetOf(REFS_TEXT, "image:", 1)),
      ),
    ).toBeNull();
    expect(
      provider.prepareRename(
        document,
        document.positionAt(offsetOf(REFS_TEXT, "services:", 1)),
      ),
    ).toBeNull();
  });

  test("templated names are not renameable (jinja mode)", () => {
    const text = 'services:\n  web:\n    depends_on:\n      - "{{ svc }}"\n';
    const document = doc(text, "jinja-docker-compose");
    const prepared = provider.prepareRename(
      document,
      document.positionAt(offsetOf(text, "{{", 2)),
    );
    expect(prepared).toBeNull();
  });
});

describe("rename: provideRenameEdits", () => {
  const provider = new RenameProvider();

  test("renaming a definition updates the key and every reference", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "  db:", 2)),
      "database",
    );
    // The `db:` definition key and the depends_on entry, in document order;
    // "cache" is another service and must not be touched.
    expect(editSummaries(document, edit)).toEqual([
      ["db", "database"],
      ["db", "database"],
    ]);
  });

  test("renaming a reference updates the definition too", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "- db", 3)),
      "database",
    );
    expect(editSummaries(document, edit)).toEqual([
      ["db", "database"],
      ["db", "database"],
    ]);
  });

  test("renaming a quoted reference edits inside the quotes", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, '"cache"', 2)),
      "caching",
    );
    expect(editSummaries(document, edit)).toEqual([
      ["cache", "caching"],
      ["cache", "caching"],
    ]);
  });

  test("renaming a volume covers the mount-source prefix and the key", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "dbdata:/var", 1)),
      "pgdata",
    );
    expect(editSummaries(document, edit)).toEqual([
      ["dbdata", "pgdata"],
      ["dbdata", "pgdata"],
    ]);
  });

  test("renaming a network map key updates its definition and uses", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "networks: [frontend]", 14)),
      "backend",
    );
    expect(editSummaries(document, edit)).toEqual([
      ["frontend", "backend"],
      ["frontend", "backend"],
    ]);
  });

  test("a reference without a local definition renames the reference only", () => {
    const text = "services:\n  web:\n    depends_on: [external]\n";
    const document = doc(text);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(text, "external", 2)),
      "other",
    );
    expect(editSummaries(document, edit)).toEqual([["external", "other"]]);
  });

  test("an invalid new name produces no edits", () => {
    for (const bad of ["", "a b", "a:b", "${V}"]) {
      const document = doc(REFS_TEXT);
      const edit = provider.provideRenameEdits(
        document,
        document.positionAt(offsetOf(REFS_TEXT, "  db:", 2)),
        bad,
      );
      expect(editSummaries(document, edit)).toEqual([]);
    }
  });

  test("cursors on non-renameable positions produce no edits", () => {
    const document = doc(REFS_TEXT);
    const edit = provider.provideRenameEdits(
      document,
      document.positionAt(offsetOf(REFS_TEXT, "image:", 1)),
      "whatever",
    );
    expect(editSummaries(document, edit)).toEqual([]);
  });
});

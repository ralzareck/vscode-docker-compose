/**
 * Tests for the completion provider in src/completionProvider.ts.
 *
 * Like the other suites, the `vscode` API is stubbed (shared hook in
 * ./stub.ts) BEFORE the extension modules are loaded. The real bundled schema
 * is loaded through schema.loadValidator() so that $ref resolution, enum
 * values and "Options include:" descriptions are exercised end to end.
 * Run with `npm test`.
 */
import { describe, test, expect, vi } from "vitest";
import * as path from "path";

import { SchemaProvider } from "@src/schema/schemaProvider";
import { CompletionItemProvider } from "@src/features/completion/completionProvider";

const repo = path.join(__dirname, "..", "..");

// src/completionProvider pulls in ./logging and ./hover, which read the
// vscode configuration: a vscode stub must be installed BEFORE loading.
/** Shape of the fake CompletionItem instances the mock produces. */
interface FakeCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
}
interface PositionLike {
  line: number;
  character: number;
}

vi.mock("vscode", () => {
  // Lines written to the output channel (activation / logging tests).
  const logLines: string[] = [];
  class CompletionItem {
    label: string;
    kind?: number;
    detail?: string;
    documentation?: string;
    insertText?: string;
    constructor(label: string, kind?: number) {
      this.label = label;
      this.kind = kind;
    }
  }
  class MarkdownString {
    value: string;
    constructor(value: string) {
      this.value = value;
    }
  }
  class Position implements PositionLike {
    line: number;
    character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }
  return {
    CompletionItem,
    CompletionItemKind: { Property: 9, Keyword: 13, EnumMember: 19, Value: 11 },
    MarkdownString,
    Position,
    workspace: { getConfiguration: () => ({ get: () => "INFO" }) },
    window: {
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
});

/**
 * Minimal TextDocument stand-in: the completion provider only uses getText(),
 * offsetAt() and (transitively) the URI-keyed YAML AST cache. `version` can be
 * overridden to simulate editing the same document (same URI) repeatedly.
 */
let nextFakeId = 0;

class FakeDocument {
  constructor(text: string, version = 1) {
    this._text = text;
    // Monotonic identity so each FakeDocument gets its own entry in the
    // provider's URI-keyed YAML AST cache (they must not share it).
    const id = nextFakeId++;
    this.uri = { toString: () => `file:///fake/compose-${id}.yaml` };
    this.version = version;
  }
  _text: string;
  uri: { toString: () => string };
  version: number;
  languageId = "docker-compose";
  fileName = "/fake/compose.yaml";

  getText(): string {
    return this._text;
  }

  /**
   * Offset of a (line, character) position, computed by scanning lines.
   * @param position The position to convert.
   * @returns The zero-based offset into the document text.
   */
  offsetAt(position: { line: number; character: number }): number {
    const lines = this._text.split("\n");
    let offset = 0;
    for (let i = 0; i < position.line && i < lines.length; i++) {
      offset += lines[i].length + 1;
    }
    return Math.min(
      offset + Math.max(position.character, 0),
      this._text.length,
    );
  }
}

const completionProvider = new CompletionItemProvider(
  SchemaProvider.getInstance(),
);

/** Shorthand: cursor at end of the last line. */
function atEnd(text: string): FakeCompletionItem[] | null {
  const doc = new FakeDocument(text);
  const lines = text.split("\n");
  const line = lines.length - 1;
  const character = (lines[line] ?? "").length;
  return (completionProvider.provideCompletionItems(
    doc as unknown as Parameters<
      typeof completionProvider.provideCompletionItems
    >[0],
    { line, character } as unknown as Parameters<
      typeof completionProvider.provideCompletionItems
    >[1],
  ) ?? null) as FakeCompletionItem[] | null;
}

/** Shorthand: cursor at a specific line/character. */
function at(
  text: string,
  line: number,
  character: number,
): FakeCompletionItem[] | null {
  return (completionProvider.provideCompletionItems(
    new FakeDocument(text) as unknown as Parameters<
      typeof completionProvider.provideCompletionItems
    >[0],
    { line, character } as unknown as Parameters<
      typeof completionProvider.provideCompletionItems
    >[1],
  ) ?? null) as FakeCompletionItem[] | null;
}

/** Labels of a suggestion list. */
function labels(items: FakeCompletionItem[] | null): string[] {
  return items ? items.map((item) => item.label) : [];
}

describe("Test completion", () => {
  const schemaProvider = SchemaProvider.getInstance();
  // Load the REAL bundled schema (same path resolution as in the extension:
  // context.asAbsolutePath('schemas/compose-spec.json')).
  schemaProvider.loadValidator({
    globalState: { get: () => undefined, update: () => Promise.resolve() },
    asAbsolutePath: (relative: string) => path.join(repo, relative),
  } as unknown as Parameters<typeof schemaProvider.loadValidator>[0]);

  const rootDoc = "serv";
  test("real bundled schema loaded for the test", () => {
    const schema = schemaProvider.getSchema();
    expect(schema).not.toBeNull();
    expect(schema?.$id).toBeTypeOf("string");
  });

  test("partial root key => top-level keys suggested", () => {
    const labelList = labels(atEnd(rootDoc));
    expect(labelList).toContain("services");
    expect(labelList).toContain("networks");
    expect(labelList).toContain("volumes");
  });

  test("root key suggestions include the x- pattern key", () => {
    const labelList = labels(atEnd(rootDoc));
    expect(labelList).toContain("x-");
  });

  test("root key suggestions carry descriptions", () => {
    const items = atEnd(rootDoc) ?? [];
    const services = items.find(
      (item) => item.label === "services",
    ) as FakeCompletionItem;
    expect(services).toBeDefined();
    expect(services.documentation).toBeTypeOf("string");
    expect(services.documentation).toBe(
      "The services that will be used by your application.",
    );
  });

  test("accepting a key suggestion inserts the colon", () => {
    const items = atEnd(rootDoc) ?? [];
    const services = items.find(
      (item) => item.label === "services",
    ) as FakeCompletionItem;
    expect(services).toBeDefined();
    expect(services.insertText).toBe("services: ");
  });

  const nestedDoc = "services:\n  web:\n    im";
  test("partial nested key => service attributes suggested", () => {
    const labelList = labels(atEnd(nestedDoc));
    expect(labelList).toContain("image");
    expect(labelList).toContain("build");
    expect(labelList).toContain("restart");
  });

  test("service attribute suggestions include x- pattern key", () => {
    const labelList = labels(atEnd(nestedDoc));
    expect(labelList).toContain("x-");
  });

  test("service attribute detail shows types", () => {
    const items = atEnd(nestedDoc) ?? [];
    const image = items.find(
      (item) => item.label === "image",
    ) as FakeCompletionItem;
    expect(image).toBeDefined();
    expect(image.detail).toBeTypeOf("string");
    expect(image.detail).toBe("string");
  });

  test("service attribute suggestions carry descriptions", () => {
    const items = atEnd(nestedDoc) ?? [];
    const image = items.find(
      (item) => item.label === "image",
    ) as FakeCompletionItem;
    expect(image).toBeDefined();
    expect(image.documentation).toBeTypeOf("string");
    expect(image.documentation).toBe(
      "Specify the image to start the container from. Can be a repository/tag, a digest, or a local image ID.",
    );
  });

  // Empty line inside a service block: pathAtOffset finds no node (the offset
  // is outside every parsed node), so the provider falls back to root keys.
  const blankInsideDoc = "services:\n  web:\n    image: nginx\n\n    ";
  test("cursor on blank line does not crash and suggests something", () => {
    const items = atEnd(blankInsideDoc);
    expect(items).toBeInstanceOf(Array);
    expect(items && items.length).toBeGreaterThan(0);
  });

  // Inserting a key BETWEEN other keys: the partial word merges with the
  // following lines into one bogus AST key ("re ports"), which previously
  // broke the schema lookup and suppressed all suggestions. Cursor on the
  // partial-key line (line 3, after "re").
  const betweenDoc =
    'services:\n  web:\n    image: nginx\n    re\n    ports:\n      - "8080:80"';
  test("partial key typed between other keys => service attributes suggested", () => {
    const labelList = labels(at(betweenDoc, 3, 6));
    expect(labelList).toContain("image");
    expect(labelList).toContain("restart");
    expect(labelList).toContain("depends_on");
  });

  const blankBetweenDoc =
    'services:\n  web:\n    image: nginx\n\n    ports:\n      - "8080:80"';
  test("blank line between other keys => service attributes suggested", () => {
    const labelList = labels(at(blankBetweenDoc, 3, 0));
    expect(labelList).toContain("image");
    expect(labelList).toContain("restart");
    expect(labelList).toContain("depends_on");
  });

  const valuePartialDoc = "services:\n  web:\n    restart: al";
  test("restart value => enum-style values suggested", () => {
    const labelList = labels(atEnd(valuePartialDoc));
    expect(labelList).toEqual(["no", "always", "on-failure", "unless-stopped"]);
  });

  const conditionDoc =
    "services:\n  web:\n    depends_on:\n      db:\n        condition: ";
  test("condition value => service states suggested", () => {
    const labelList = labels(atEnd(conditionDoc));
    expect(labelList).toEqual([
      "service_started",
      "service_healthy",
      "service_completed_successfully",
    ]);
  });

  const booleanDoc = "services:\n  web:\n    tty: ";
  test("boolean value => true/false suggested", () => {
    const labelList = labels(atEnd(booleanDoc));
    expect(labelList).toContain("true");
    expect(labelList).toContain("false");
  });

  test("boolean|string key suggests literals AND true/false", () => {
    const stdinOpenDoc = "services:\n  web:\n    stdin_open: ";
    const labelList = labels(atEnd(stdinOpenDoc));
    expect(labelList).toContain("true");
    expect(labelList).toContain("false");
  });

  test("cursor at column 0 of a complete key line still resolves", () => {
    const text = "services:\n  web:\n    image: x";
    const items = at(text, 0, 0);
    expect(items).toBeInstanceOf(Array);
    expect(items && items.length).toBeGreaterThan(0);
  });

  test("comment line => no completions", () => {
    const text = "# note: this is a comment";
    expect(atEnd(text)).toBeNull();
  });

  test("no schema fallback: value position on unknown key => null", () => {
    const text = "services:\n  web:\n    totally_unknown_key: ";
    expect(atEnd(text)).toBeNull();
  });

  // The YAML AST cache is keyed by URI only (with the version stored alongside
  // the doc): the SAME document with a bumped version must be re-parsed, not
  // served from a stale cache entry.
  test("same URI with bumped version => cache re-parses new content", () => {
    const v1Text = "services:\n  web:\n    restart: al";
    const doc = new FakeDocument(v1Text);
    const lines1 = v1Text.split("\n");
    const before = labels(
      (completionProvider.provideCompletionItems(
        doc as unknown as Parameters<
          typeof completionProvider.provideCompletionItems
        >[0],
        {
          line: lines1.length - 1,
          character: (lines1[lines1.length - 1] ?? "").length,
        } as unknown as Parameters<
          typeof completionProvider.provideCompletionItems
        >[1],
      ) ?? null) as FakeCompletionItem[] | null,
    );
    const v2Text = "services:\n  web:\n    tty: ";
    doc._text = v2Text;
    doc.version = 2;
    const lines2 = v2Text.split("\n");
    const after = labels(
      (completionProvider.provideCompletionItems(
        doc as unknown as Parameters<
          typeof completionProvider.provideCompletionItems
        >[0],
        {
          line: lines2.length - 1,
          character: (lines2[lines2.length - 1] ?? "").length,
        } as unknown as Parameters<
          typeof completionProvider.provideCompletionItems
        >[1],
      ) ?? null) as FakeCompletionItem[] | null,
    );
    expect(before).toEqual(["no", "always", "on-failure", "unless-stopped"]);
    expect(after).toEqual(["true", "false"]);
  });
});

/**
 * Tests for the document symbol provider (src/symbolProvider.ts).
 *
 * The vscode API is replaced with vi.mock('vscode'): Vitest hoists the mock
 * above every import, which replaces both the Module._load hook and the
 * late-require dance from the plain-Node suites.
 */
import { describe, test, expect, vi } from "vitest";

import { DocumentSymbolProvider } from "@src/features/symbol/symbolProvider";
import { SAMPLE_SYMBOL } from "@test/samples";
import { fakeDoc, fileUri } from "@test/stub";

// A fake vscode API exposing just what symbolProvider (and its transitive
// imports: hoverProvider -> schema -> logging) touch.
/** Minimal position/range shapes matching what the tests assert on. */
interface PositionLike {
  line: number;
  character: number;
}
interface RangeLike {
  start: PositionLike;
  end: PositionLike;
}
/** Shape of the fake DocumentSymbol instances the mock produces. */
interface FakeSymbol {
  name: string;
  detail: string;
  kind: number;
  range: RangeLike;
  selectionRange: RangeLike;
  children: FakeSymbol[];
}

vi.mock("vscode", () => {
  const logLines: string[] = [];
  class DocumentSymbol {
    name: string;
    detail: string;
    kind: number;
    range: RangeLike;
    selectionRange: RangeLike;
    children: FakeSymbol[];
    constructor(
      name: string,
      detail: string,
      kind: number,
      range: RangeLike,
      selectionRange: RangeLike,
    ) {
      this.name = name;
      this.detail = detail;
      this.kind = kind;
      this.range = range;
      this.selectionRange = selectionRange;
      this.children = [];
    }
  }
  class Range implements RangeLike {
    start: PositionLike;
    end: PositionLike;
    constructor(start: PositionLike, end: PositionLike) {
      this.start = start;
      this.end = end;
    }
  }
  return {
    logLines,
    SymbolKind: { Object: 18, Property: 6 },
    DocumentSymbol,
    Range,
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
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

const composeDoc = () =>
  fakeDoc(SAMPLE_SYMBOL, {
    uri: fileUri("/sample.yaml"),
    fileName: "/sample.yaml",
  });

describe("Test symbol provider", () => {
  const symbolProvider = new DocumentSymbolProvider();
  const symbols = symbolProvider.provideDocumentSymbols(
    composeDoc(),
  ) as unknown as FakeSymbol[];
  const find = (name: string) =>
    symbols.find((s) => s.name === name) as FakeSymbol;
  const lineOf = (needle: string) =>
    SAMPLE_SYMBOL.split("\n").findIndex((l) => l.includes(needle));

  test("top-level keys become symbols, in document order", () => {
    expect(symbols.map((s) => s.name)).toEqual([
      "name",
      "services",
      "volumes",
      "x-custom",
    ]);
  });

  test("service names are children of services, in document order", () => {
    expect(find("services").children.map((s) => s.name)).toEqual(["web", "db"]);
  });

  test("a mapping value is a SymbolKind.Object, a scalar value a SymbolKind.Property", () => {
    expect(find("services").kind).toBe(18);
    expect(find("services").children.find((s) => s.name === "web")?.kind).toBe(
      18,
    );
    expect(find("name").kind).toBe(6);
  });

  test("service attributes are grandchildren, sequence items are NOT emitted", () => {
    const web = find("services").children.find(
      (s) => s.name === "web",
    ) as FakeSymbol;
    expect(web.children.map((s) => s.name)).toEqual([
      "image",
      "ports",
      "logging",
    ]);
  });

  test("selection range points at the key, full range spans the value", () => {
    const web = find("services").children.find(
      (s) => s.name === "web",
    ) as FakeSymbol;
    const image = web.children.find((s) => s.name === "image") as FakeSymbol;
    expect(image.selectionRange.start.line).toBe(lineOf("image: nginx"));
    expect(image.range.end.line).toBe(lineOf("image: nginx"));
  });

  test("a mapping symbol spans its whole value block (down to the last service)", () => {
    const services = find("services");
    expect(services.range.start.line).toBe(lineOf("services:"));
    expect(services.range.end.line).toBeGreaterThanOrEqual(
      lineOf("image: postgres"),
    );
    expect(services.range.end.line).toBeLessThan(lineOf("volumes:"));
  });

  test("an empty value (`logging:`) still yields a symbol", () => {
    const web = find("services").children.find(
      (s) => s.name === "web",
    ) as FakeSymbol;
    const logging = web.children.find(
      (s) => s.name === "logging",
    ) as FakeSymbol;
    expect(logging).toBeDefined();
    expect(logging.kind).toBe(6);
  });

  test("a non-compose document -> no symbols", () => {
    const unrelated = symbolProvider.provideDocumentSymbols(
      fakeDoc(SAMPLE_SYMBOL, {
        uri: fileUri("/data.json"),
        languageId: "json",
        fileName: "/data.json",
      }),
    );
    expect(unrelated).toEqual([]);
  });

  test("parse-error document -> no crash, returns an array", () => {
    const broken = symbolProvider.provideDocumentSymbols(
      fakeDoc("::: not yaml [", {
        uri: fileUri("/broken.yaml"),
        fileName: "/broken.yaml",
      }),
    );
    expect(Array.isArray(broken)).toBe(true);
  });

  test("empty document -> no symbols (no AST contents)", () => {
    const blank = symbolProvider.provideDocumentSymbols(
      fakeDoc("", { uri: fileUri("/empty.yaml"), fileName: "/empty.yaml" }),
    );
    expect(blank).toEqual([]);
  });

  test("second call served from the shared AST cache (same result)", () => {
    const again = symbolProvider.provideDocumentSymbols(composeDoc());
    expect(again.length).toBe(symbols.length);
    expect(again[0].name).toBe(symbols[0].name);
  });
});

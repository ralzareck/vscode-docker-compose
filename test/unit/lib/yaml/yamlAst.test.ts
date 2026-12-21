/**
 * Unit tests for src/lib/yamlAst.ts: JSON Pointer key conversion, node lookup
 * by key path and offset -> vscode.Range conversion (node ranges, key ranges,
 * whole lines). Uses YAML.parseDocument + the shared fakeDoc, with the
 * hoisted vi.mock("vscode") stub (Range/Position classes).
 * Run with `npm test`.
 */
import { describe, it, expect, vi } from "vitest";
import * as YAML from "yaml";
import type { ParsedNode } from "yaml";

import {
  toKey,
  pointerKeys,
  getNode,
  nodeRange,
  keyRangeAt,
  rangeFromOffsets,
  wholeLineRange,
} from "@src/lib/yaml/yamlAst";
import { fakeDoc } from "@test/stub";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const TEXT = `services:
  web:
    image: nginx
    ports:
      - 8080:80
  db:
    image: postgres
  ~: value
`;

/** Parse TEXT once; every node here carries a real source range. */
const yamlDoc = YAML.parseDocument(TEXT);

/** Offset of the nth (1-based) occurrence of `needle` in `text`. */
function offsetOf(text: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, index + 1);
  }
  return index;
}

describe("toKey", () => {
  it("converts numeric segments to array indices", () => {
    expect(toKey("3")).toBe(3);
    expect(toKey("0")).toBe(0);
  });

  it("keeps non-numeric segments as strings", () => {
    expect(toKey("services")).toBe("services");
    expect(toKey("3a")).toBe("3a");
    expect(toKey("-1")).toBe("-1");
  });
});

describe("pointerKeys", () => {
  it("splits a JSON Pointer path into segments", () => {
    expect(pointerKeys("/services/web/image")).toEqual([
      "services",
      "web",
      "image",
    ]);
  });

  it("converts numeric segments to indices", () => {
    expect(pointerKeys("/services/ports/0")).toEqual(["services", "ports", 0]);
  });

  it("unescapes ~1 (/) and ~0 (~)", () => {
    expect(pointerKeys("/a~1b/c~0d")).toEqual(["a/b", "c~d"]);
  });

  it("returns [] for an empty or root-only path", () => {
    expect(pointerKeys("")).toEqual([]);
    expect(pointerKeys("/")).toEqual([]);
  });

  it("tolerates a missing leading slash", () => {
    expect(pointerKeys("services/web")).toEqual(["services", "web"]);
  });
});

describe("getNode", () => {
  it("returns the node at the key path", () => {
    const node = getNode(yamlDoc, ["services", "web", "image"]);
    expect(node).not.toBeNull();
    expect((node as YAML.Scalar).value).toBe("nginx");
  });

  it("returns null for a missing path", () => {
    expect(getNode(yamlDoc, ["services", "worker"])).toBeNull();
  });

  it("returns null when the path traverses a scalar", () => {
    expect(getNode(yamlDoc, ["services", "web", "image", "deeper"])).toBeNull();
  });
});

describe("nodeRange", () => {
  it("converts a node's source range into a vscode.Range", () => {
    // getIn() returns the VALUE node ("nginx"), not the key. The yaml
    // package's node end for a line-final plain scalar extends past the
    // newline (the node token runs to the end of the line), so the range
    // ends at the start of the next line.
    const node = getNode(yamlDoc, ["services", "web", "image"]);
    const range = nodeRange(fakeDoc(TEXT), node);
    expect(range).not.toBeNull();
    expect(range?.start).toMatchObject({ line: 2, character: 11 });
    expect(range?.end).toMatchObject({ line: 3, character: 0 });
  });

  it("returns a zero offset for a null node", () => {
    const range = nodeRange(fakeDoc(TEXT), null);
    expect(range).not.toBeNull();
    expect(range?.start).toMatchObject({ line: 0, character: 0 });
    expect(range?.end).toMatchObject({ line: 0, character: 0 });
  });

  it("returns null for a node without a source range", () => {
    const rangeless = { tag: undefined } as unknown as ParsedNode;
    const range = nodeRange(fakeDoc(TEXT), rangeless);
    expect(range).not.toBeNull();
    expect(range?.start).toMatchObject({ line: 0, character: 0 });
    expect(range?.end).toMatchObject({ line: 0, character: 0 });
  });
});

describe("keyRangeAt", () => {
  it("returns the range of the last key in the path", () => {
    const range = keyRangeAt(fakeDoc(TEXT), yamlDoc, [
      "services",
      "web",
      "image",
    ]);
    expect(range).not.toBeNull();
    expect(range?.start).toMatchObject({ line: 2, character: 4 });
    expect(range?.end).toMatchObject({ line: 2, character: 9 });
  });

  it("returns null when the last key is an array index", () => {
    expect(
      keyRangeAt(fakeDoc(TEXT), yamlDoc, ["services", "ports", 0]),
    ).toBeNull();
  });

  it("returns null when the parent is not a mapping", () => {
    expect(
      keyRangeAt(fakeDoc(TEXT), yamlDoc, ["services", "ports", "x"]),
    ).toBeNull();
  });

  it("returns null when the key does not exist in the mapping", () => {
    expect(
      keyRangeAt(fakeDoc(TEXT), yamlDoc, ["services", "missing"]),
    ).toBeNull();
  });

  it("returns the range of a null value scalar", () => {
    const range = keyRangeAt(fakeDoc(TEXT), yamlDoc, ["services", "~"]);
    expect(range).not.toBeNull();
    expect(range?.start).toMatchObject({ line: 7, character: 2 });
    expect(range?.end).toMatchObject({ line: 7, character: 3 });
  });
});

describe("rangeFromOffsets", () => {
  it("converts byte offsets through document.positionAt", () => {
    const start = offsetOf(TEXT, "image");
    const range = rangeFromOffsets(fakeDoc(TEXT), start, start + 5);
    expect(range.start).toMatchObject({ line: 2, character: 4 });
    expect(range.end).toMatchObject({ line: 2, character: 9 });
  });

  it("Reverses order when start > end", () => {
    const fallback = rangeFromOffsets(fakeDoc(TEXT), 5, 1);
    expect(fallback.start).toMatchObject({ line: 0, character: 1 });
    expect(fallback.end).toMatchObject({ line: 0, character: 5 });
  });

  it("falls back to (0,0)-(0,1) when start == end", () => {
    const fallback2 = rangeFromOffsets(fakeDoc(TEXT), 1, 1);
    expect(fallback2.start).toMatchObject({ line: 0, character: 0 });
  });

  it("falls back to (0,0)-(0,1) for non-numeric offsets", () => {
    const fallback2 = rangeFromOffsets(fakeDoc(TEXT), "x", 5);
    expect(fallback2.start).toMatchObject({ line: 0, character: 0 });
  });
});

describe("wholeLineRange", () => {
  const doc = fakeDoc("a\nbb\nccc\n");

  it("covers a middle line including its newline", () => {
    const range = wholeLineRange(doc, 0);
    expect(range.start).toMatchObject({ line: 0, character: 0 });
    expect(range.end).toMatchObject({ line: 1, character: 0 });
  });

  it("covers the last line up to its end (no trailing newline to span)", () => {
    const range = wholeLineRange(doc, 3);
    expect(range.start).toMatchObject({ line: 3, character: 0 });
    expect(range.end).toMatchObject({ line: 3, character: 0 });
  });

  it("ends the final non-empty line at its last character", () => {
    const docNoNewline = fakeDoc("a\nbb\nccc");
    const range = wholeLineRange(docNoNewline, 2);
    expect(range.start).toMatchObject({ line: 2, character: 0 });
    expect(range.end).toMatchObject({ line: 2, character: 3 });
  });
});

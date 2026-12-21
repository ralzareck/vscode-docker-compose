/**
 * Unit tests for src/lib/lineRanges.ts: Range covering functions + the shared 
 * fakeDoc, with the hoisted vi.mock("vscode") stub (Range/Position classes).
 * Run with `npm test`.
 */
import { describe, it, expect, vi } from "vitest";

import { wholeLineRange } from "@src/lib/lineRanges";
import { fakeDoc } from "@test/stub";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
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

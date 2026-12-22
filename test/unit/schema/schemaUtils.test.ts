/**
 * Unit tests for src/schema/schemaUtils.ts: the stateless schema-text functions
 * (JSON parsing with logging, reading the bundled schema through a fake
 * extension context). The hoisted vi.mock("vscode") stub backs the Logger.
 * Run with `npm test`.
 */
import { describe, test, expect, vi } from "vitest";
import * as path from "path";
import type { ExtensionContext } from "vscode";

import { parseSchema, readBundledSchema } from "@src/schema/schemaUtils";
import { logLines } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.join(__dirname, "..", "..", "..");

/** Fake ExtensionContext: resolves paths against the real repository root. */
function fakeContext(asBase = repo): ExtensionContext {
  return {
    asAbsolutePath: (p: string) => path.join(asBase, p),
  } as unknown as ExtensionContext;
}

describe("parseSchema", () => {
  test("parses valid JSON into an object", () => {
    const parsed = parseSchema('{"type": "object"}');
    expect(parsed).toEqual({ type: "object" });
  });

  test("returns null and warns for text that is not valid JSON", () => {
    const before = logLines.length;
    expect(parseSchema("{not json")).toBeNull();
    const newLines = logLines.slice(before);
    expect(newLines.some((line) => line.includes("not valid JSON"))).toBe(true);
  });

  test("returns null without a warning for missing text (nothing cached)", () => {
    const before = logLines.length;
    expect(parseSchema(undefined)).toBeNull();
    expect(parseSchema(null)).toBeNull();
    // The normal "Update Compose Schema was never run" case logs nothing.
    expect(logLines.slice(before)).toEqual([]);
  });
});

describe("readBundledSchemaSchema", () => {
  test("reads and parses the real bundled compose-spec schema", () => {
    const schema = readBundledSchema(fakeContext());
    expect(schema).not.toBeNull();
    expect(schema?.properties).toBeDefined();
    expect(schema?.["$defs"]).toBeDefined();
  });

  test("returns null and logs an error when the file cannot be read", () => {
    const before = logLines.length;
    const broken = fakeContext(path.join(repo, "does-not-exist"));
    expect(readBundledSchema(broken)).toBeNull();
    const newLines = logLines.slice(before);
    expect(
      newLines.some((line) => line.includes("Cannot load bundled schema")),
    ).toBe(true);
  });
});

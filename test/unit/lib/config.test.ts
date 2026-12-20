/**
 * Unit tests for src/lib/config.ts: the size limit check (UTF-8 bytes, not
 * UTF-16 code units) and the settings reader. The hoisted vi.mock("vscode")
 * stub backs getConfiguration().
 * Run with `npm test`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { isTooLarge, getConfig } from "@src/lib/config";
import { MAX_FILE_BYTES } from "@src/lib/constants";
import { settings } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

describe("isTooLarge", () => {
  it("accepts documents up to MAX_FILE_BYTES", () => {
    expect(isTooLarge("x".repeat(MAX_FILE_BYTES))).toBe(false);
    expect(isTooLarge("x".repeat(MAX_FILE_BYTES - 1))).toBe(false);
  });

  it("rejects documents above MAX_FILE_BYTES", () => {
    expect(isTooLarge("x".repeat(MAX_FILE_BYTES + 1))).toBe(true);
  });

  it("measures UTF-8 bytes, so multibyte content counts per byte", () => {
    // "€" is 3 bytes in UTF-8 but 1 UTF-16 code unit: MAX_FILE_BYTES/3
    // characters already exceed the limit.
    const euro = "\u20AC".repeat(Math.floor(MAX_FILE_BYTES / 3) + 1);
    expect(isTooLarge(euro)).toBe(true);
  });
});

describe("getConfig", () => {
  beforeEach(() => {
    delete settings.includeYml;
    delete settings.logLevel;
  });

  it("returns the default when the setting is unset", () => {
    expect(getConfig("includeYml", false)).toBe(false);
    expect(getConfig("logLevel", "INFO")).toBe("INFO");
  });

  it("returns the configured value when set", () => {
    settings.includeYml = true;
    expect(getConfig("includeYml", false)).toBe(true);
  });

  it("keeps working after a setting is removed again", () => {
    settings.logLevel = "DEBUG";
    expect(getConfig("logLevel", "INFO")).toBe("DEBUG");
    delete settings.logLevel;
    expect(getConfig("logLevel", "INFO")).toBe("INFO");
  });
});

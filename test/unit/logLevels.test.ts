/**
 * Unit tests for src/lib/logger/logLevels.ts: string <-> enum log-level
 * conversion and the list of valid setting values. Pure logic, no vscode
 * dependency. Run with `npm test`.
 */
import { describe, it, expect } from "vitest";

import {
  fromString,
  toString,
  getValidLevels,
} from "@src/lib/logger/logLevels";
import { LogLevel } from "@src/lib/logger/logTypes";

describe("fromString", () => {
  it("maps every valid level name to its enum value", () => {
    expect(fromString("OFF")).toBe(LogLevel.Off);
    expect(fromString("ERROR")).toBe(LogLevel.Error);
    expect(fromString("WARN")).toBe(LogLevel.Warn);
    expect(fromString("INFO")).toBe(LogLevel.Info);
    expect(fromString("DEBUG")).toBe(LogLevel.Debug);
    expect(fromString("TRACE")).toBe(LogLevel.Trace);
  });

  it("falls back to Info for an unknown level", () => {
    // The setting's type guards this at runtime, but a hand-edited
    // settings.json can still carry anything.
    expect(fromString("verbose" as "INFO")).toBe(LogLevel.Info);
  });
});

describe("toString", () => {
  it("maps every enum value to its level name", () => {
    expect(toString(LogLevel.Off)).toBe("OFF");
    expect(toString(LogLevel.Error)).toBe("ERROR");
    expect(toString(LogLevel.Warn)).toBe("WARN");
    expect(toString(LogLevel.Info)).toBe("INFO");
    expect(toString(LogLevel.Debug)).toBe("DEBUG");
    expect(toString(LogLevel.Trace)).toBe("TRACE");
  });
});

describe("getValidLevels", () => {
  it("lists all supported level names", () => {
    expect(getValidLevels()).toEqual([
      "OFF",
      "DEBUG",
      "TRACE",
      "INFO",
      "WARN",
      "ERROR",
    ]);
  });

  it("round-trips every valid level through both directions", () => {
    for (const level of getValidLevels()) {
      expect(toString(fromString(level as "INFO"))).toBe(level);
    }
  });
});

// test/unit/describeError.test.ts (or inside an existing lib-focused suite)
import { describe, test, expect, vi } from "vitest";
import { describeError } from "@src/lib/errors/describeError";

describe("describeError", () => {
  test("Error instance -> its message", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
  });

  test("empty message -> empty string (log format unchanged)", () => {
    expect(describeError(new Error(""))).toBe("");
  });

  test("non-Error thrown values -> String(value)", () => {
    expect(describeError("plain failure")).toBe("plain failure");
    expect(describeError(42)).toBe("42");
    expect(describeError(undefined)).toBe("undefined");
  });
});

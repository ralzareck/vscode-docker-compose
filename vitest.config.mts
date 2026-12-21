// @ts-check
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@src": path.resolve(import.meta.dirname, "src"),
      "@test": path.resolve(import.meta.dirname, "test"),
      "@root": import.meta.dirname,
    },
  },
  test: {
    // Only the unit suites in test/unit — never stray compiled copies
    // (a stale dist/test from an older build must never be picked up).
    include: ["test/unit/**/*.test.ts"],

    // Plain Node API tests (HTTP servers, fs, TextMate WASM) — no jsdom needed.
    environment: "node",

    // The alias-budget and 2 MB-emoji tests take ~2.5s locally; leave headroom
    // for slower CI runners before the 5s default starts flaking.
    testTimeout: 10_000,

    // The suites import describe/it/expect explicitly — keep it that way
    // (no "types": ["vitest/globals"] needed in tsconfig).
    globals: false,

    reporters: [["default", { summary: false }], "html"],
  },
});

/**
 * Unit tests for src/lib/logger/logProvider.ts: the lazy singleton (no
 * vscode API access before the first log), level filtering driven by the
 * cached `dockerComposeSyntax.logLevel` level (refreshed by
 * setLevelFromConfig()), and the live level change (no reload needed).
 * Run with `npm test`.
 */
import { describe, test, expect, vi, beforeEach } from "vitest";
import * as vscode from "vscode";

import { Logger } from "@src/lib/logger/logProvider";
import { logLines, settings } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

/** Drop everything logged so far (the singleton persists across tests). */
function clearLogs(): void {
  logLines.length = 0;
}

describe("Logger (lazy singleton)", () => {
  beforeEach(() => {
    delete settings.logLevel;
    clearLogs();
  });

  test("creating and holding the logger does not touch vscode", () => {
    // First getInstance() in this file: the constructor must not create the
    // channel or read the configuration — nothing is logged yet.
    const logger = Logger.getInstance();
    expect(logLines).toEqual([]);
    logger.info("first message");
    // The first real log creates the channel with the startup line.
    expect(logLines.some((line) => line.includes("Logger started"))).toBe(true);
    expect(logLines.some((line) => line.includes("first message"))).toBe(true);
  });

  test("the startup line is logged exactly once", () => {
    const logger = Logger.getInstance();
    logger.info("one");
    logger.warn("two");
    clearLogs();
    logger.error("three");
    expect(logLines).toHaveLength(1); // "three", no second "Logger started"
    expect(logLines[0]).toContain("three");
  });

  test("getChannel() returns the one channel that receives the logs", () => {
    const logger = Logger.getInstance();
    const channel = logger.getChannel();
    logger.info("via logger");
    // The stub channel records into logLines — the same object getChannel()
    // returned (extension.ts pushes exactly this object for disposal).
    expect(logLines.some((line) => line.includes("via logger"))).toBe(true);
    expect(channel).toBe(logger.getChannel());
  });
});

describe("Logger (level filtering)", () => {
  beforeEach(() => {
    delete settings.logLevel;
    // Re-prime the cached level at the INFO default, then drop the
    // "Log level changed: INFO" confirmation so tests see clean output.
    Logger.getInstance().setLevelFromConfig();
    clearLogs();
  });
  test("the level cache must be primed before a new level applies", () => {
    const logger = Logger.getInstance();
    settings.logLevel = "OFF";
    // No setLevelFromConfig() yet: the cache still says INFO, so the message
    // passes. This documents the trap that motivates the activate() priming.
    logger.error("before priming");
    expect(logLines.join("\n")).toContain("before priming");
    // Priming applies the setting: the next message is dropped.
    logger.setLevelFromConfig();
    logger.error("after priming");
    expect(logLines.join("\n")).not.toContain("after priming");
  });

  test("INFO default: debug is dropped, info passes", () => {
    const logger = Logger.getInstance();
    logger.debug("too verbose");
    logger.info("visible");
    const logged = logLines.join("\n");
    expect(logged).not.toContain("too verbose");
    expect(logged).toContain("visible");
  });

  test("a higher minimum drops lower levels", () => {
    settings.logLevel = "WARN";
    const logger = Logger.getInstance();
    logger.setLevelFromConfig();
    clearLogs();
    logger.info("dropped");
    logger.warn("kept");
    const logged = logLines.join("\n");
    expect(logged).not.toContain("dropped");
    expect(logged).toContain("kept");
  });

  test("OFF drops everything and never creates the channel", () => {
    settings.logLevel = "OFF";
    const logger = Logger.getInstance();
    logger.setLevelFromConfig();
    logger.error("silent");
    logger.trace("also silent");
    expect(logLines).toEqual([]);
  });
  test("a setting change applies only after setLevelFromConfig()", () => {
    const logger = Logger.getInstance();
    settings.logLevel = "ERROR";
    // The configuration listener calls setLevelFromConfig(); until then the
    // old cached level still rules.
    logger.info("still at INFO");
    expect(logLines.join("\n")).toContain("still at INFO");
    logger.setLevelFromConfig();
    clearLogs();
    logger.info("dropped now");
    logger.error("visible now");
    const logged = logLines.join("\n");
    expect(logged).not.toContain("dropped now");
    expect(logged).toContain("visible now");
  });

  test("an unknown level falls back to INFO", () => {
    settings.logLevel = "verbose";
    const logger = Logger.getInstance();
    logger.setLevelFromConfig();
    clearLogs();
    logger.info("passes at INFO");
    logger.trace("still dropped");
    const logged = logLines.join("\n");
    expect(logged).toContain("passes at INFO");
    expect(logged).not.toContain("still dropped");
  });
  test("an unreadable config falls back to the default level", () => {
    vi.spyOn(vscode.workspace, "getConfiguration").mockImplementationOnce(
      () => {
        throw new Error("boom");
      },
    );
    const logger = Logger.getInstance();
    // getConfig() throws: setLevelFromConfig() catches and keeps the default.
    logger.setLevelFromConfig();
    clearLogs();
    logger.debug("too verbose");
    logger.info("visible");
    const logged = logLines.join("\n");
    expect(logged).not.toContain("too verbose");
    expect(logged).toContain("visible");
  });

  test("before priming, the cached level is the INFO default", () => {
    settings.logLevel = "WARN";
    const logger = Logger.getInstance();
    logger.warn("passes at default INFO"); // user's WARN ignored — the trap
    expect(logLines.join("\n")).toContain("passes at default INFO");
  });
});

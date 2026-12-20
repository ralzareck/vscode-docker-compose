/**
 * Tests for the schema auto-update (SchemaProvider.autoUpdateIfStale): the
 * dockerComposeSyntax.autoUpdateDays setting decides whether a stale
 * downloaded schema is refreshed at activation.
 *
 * fetchJson is mocked (no network); the update path runs against an isolated
 * SchemaProvider.create() and a fake globalState, so the singleton and real
 * settings stay untouched.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";

import { SchemaProvider } from "@src/schema/schemaProvider";
import { fetchJson } from "@src/lib/download";
import { SCHEMA_STATE_KEY, SCHEMA_UPDATED_KEY } from "@src/lib/constants";
import { logLines, settings } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

vi.mock("@src/lib/download", () => ({
  fetchJson: vi.fn(async () => ({
    $id: "https://example.test/compose-spec.json",
    type: "object",
    properties: { services: { type: "object" } },
  })),
}));

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fake globalState backed by a plain record the test can inspect. */
const makeContext = (cache: Record<string, unknown>) =>
  ({
    asAbsolutePath: (p: string) => p,
    globalState: {
      get: (key: string) => cache[key],
      update: async (key: string, value: unknown) => {
        cache[key] = value;
      },
    },
  }) as unknown as Parameters<
    ReturnType<typeof SchemaProvider.create>["autoUpdateIfStale"]
  >[0];

describe("schema auto-update", () => {
  beforeEach(() => {
    vi.mocked(fetchJson).mockClear();
    delete settings.autoUpdateDays;
  });

  test("setting off -> nothing downloaded", async () => {
    const cache: Record<string, unknown> = {
      [SCHEMA_STATE_KEY]: "{}",
      [SCHEMA_UPDATED_KEY]: 0, // ancient
    };
    const provider = SchemaProvider.create();
    await expect(
      provider.autoUpdateIfStale(makeContext(cache)),
    ).resolves.toBeNull();
    expect(fetchJson).not.toHaveBeenCalled();
  });

  test("no cached schema -> nothing downloaded (bundled is current)", async () => {
    settings.autoUpdateDays = 7;
    const provider = SchemaProvider.create();
    await expect(
      provider.autoUpdateIfStale(makeContext({})),
    ).resolves.toBeNull();
    expect(fetchJson).not.toHaveBeenCalled();
  });

  test("recently updated schema -> nothing downloaded", async () => {
    settings.autoUpdateDays = 7;
    const cache: Record<string, unknown> = {
      [SCHEMA_STATE_KEY]: "{}",
      [SCHEMA_UPDATED_KEY]: Date.now() - 2 * DAY_MS,
    };
    const provider = SchemaProvider.create();
    await expect(
      provider.autoUpdateIfStale(makeContext(cache)),
    ).resolves.toBeNull();
    expect(fetchJson).not.toHaveBeenCalled();
  });

  test("stale cached schema -> downloaded, timestamp saved", async () => {
    settings.autoUpdateDays = 7;
    const cache: Record<string, unknown> = {
      [SCHEMA_STATE_KEY]: "{}",
      [SCHEMA_UPDATED_KEY]: Date.now() - 8 * DAY_MS,
    };
    const provider = SchemaProvider.create();
    const version = await provider.autoUpdateIfStale(makeContext(cache));
    console.log("UPDATE LOG:", JSON.stringify(logLines));
    expect(version).toBe("https://example.test/compose-spec.json");
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(typeof cache[SCHEMA_UPDATED_KEY]).toBe("number");
    expect(cache[SCHEMA_UPDATED_KEY] as number).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  test("timestamp unknown (cached by an older version) -> refreshed once", async () => {
    settings.autoUpdateDays = 1;
    const cache: Record<string, unknown> = {
      [SCHEMA_STATE_KEY]: "{}",
    };
    const provider = SchemaProvider.create();
    await expect(provider.autoUpdateIfStale(makeContext(cache))).resolves.toBe(
      "https://example.test/compose-spec.json",
    );
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });
});

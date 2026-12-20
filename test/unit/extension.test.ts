/**
 * Tests for src/extension.ts activation: what activation logs and the
 * broken-cached-schema fallback. The full behavior suite was split into
 * diagnostic.test.ts (validation) and recognition.test.ts (document
 * recognition).
 *
 * The real extension code runs against the shared vscode mock in
 * @test/mocks/vscode; the TypeScript source is imported directly (no
 * compiled dist/ needed). The vi.mock factory is hoisted above every import.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { activate } from "@src/extension";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { SCHEMA_URI_STRING } from "@src/schema/schemaViewer";
import { fetchJson } from "@src/lib/download";
import { SCHEMA_STATE_KEY, SCHEMA_UPDATED_KEY } from "@src/lib/constants";
import {
  contentProviders,
  executedCommands,
  logLines,
  registeredCommands,
  settings,
  statusBarItems,
  statusBarMessages,
  textDocuments,
  Uri,
  warnings,
} from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

// The download is mocked so the updateSchema command can run end-to-end
// (only the auto-update/update tests resolve it; nothing else fetches).
vi.mock("@src/lib/download", () => ({ fetchJson: vi.fn() }));

const repo = path.resolve(__dirname, "..", "..");

// Activation context good enough for activate() to pick the bundled schema.
const context = {
  subscriptions: [] as unknown[],
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

// What activation alone logged (later tests log errors on purpose).
let activationLog: string[] = [];

beforeAll(() => {
  activate(context as unknown as Parameters<typeof activate>[0]);
  activationLog = logLines.slice();
});

describe("extension", () => {
  test("activation with no cached schema -> no WARN/ERROR in the log", () => {
    expect(
      activationLog.some((l) => /\[(WARN|ERROR)\]/.test(l)),
      activationLog.join("\n"),
    ).toBe(false);
  });

  test("activation logs which schema is used", () => {
    expect(activationLog.some((l) => /Using the bundled schema/.test(l))).toBe(
      true,
    );
  });

  test("status bar shows the active schema source, click to update", () => {
    const item = statusBarItems.find(
      (i) => i.command === "docker-compose-syntax.updateSchema",
    );
    expect(item).toBeDefined();
    expect(item?.text).toContain("compose-spec: bundled");
  });

  test("status bar has a show-schema item, click to open the schema", () => {
    const item = statusBarItems.find(
      (i) => i.command === "docker-compose-syntax.showSchema",
    );
    expect(item).toBeDefined();
    expect(item?.text).toContain("$(json)");
  });

  test("showSchema command opens the read-only schema viewer", async () => {
    const handler = registeredCommands.get("docker-compose-syntax.showSchema");
    if (!handler) {
      expect.unreachable("showSchema command not registered");
      return;
    }
    await handler();
    // Compare by URI string: each Uri.parse() call builds fresh functions.
    expect(executedCommands).toHaveLength(1);
    expect(executedCommands[0]?.command).toBe("vscode.open");
    expect(String(executedCommands[0]?.args[0])).toBe(
      "compose-schema://schema/compose-spec.json",
    );
    const viewer = contentProviders.get("compose-schema") as
      { provideTextDocumentContent(uri: unknown): string } | undefined;
    if (!viewer) {
      expect.unreachable("schema viewer not registered");
      return;
    }
    const schema = JSON.parse(
      viewer.provideTextDocumentContent(
        Uri.parse("compose-schema://schema/compose-spec.json"),
      ),
    ) as Record<string, unknown>;
    expect(schema.properties).toBeDefined();
    expect(
      (schema.properties as Record<string, unknown>).services,
    ).toBeDefined();
  });

  test("updating the schema refreshes an already-open viewer", async () => {
    const viewer = contentProviders.get("compose-schema") as
      | {
          provideTextDocumentContent(uri: unknown): string;
          onDidChange(listener: (event: unknown) => void): { dispose(): void };
        }
      | undefined;
    if (!viewer) {
      expect.unreachable("schema viewer not registered");
      return;
    }
    const events: unknown[] = [];
    viewer.onDidChange((event) => events.push(event));

    const showHandler = registeredCommands.get(
      "docker-compose-syntax.showSchema",
    );
    if (!showHandler) {
      expect.unreachable("showSchema command not registered");
      return;
    }
    await showHandler();

    // Run "Update Compose Schema" with a mocked download.
    vi.mocked(fetchJson).mockResolvedValueOnce({
      $id: "https://example.test/compose-spec-v2.json",
      type: "object",
      properties: { services: { type: "object" } },
    });
    const updateHandler = registeredCommands.get(
      "docker-compose-syntax.updateSchema",
    );
    if (!updateHandler) {
      expect.unreachable("updateSchema command not registered");
      return;
    }
    await updateHandler();

    // The already-open viewer was refreshed in place: onDidChange fired and
    // the served content is the freshly downloaded schema.
    expect(events.length).toBeGreaterThan(0);
    const served = JSON.parse(
      viewer.provideTextDocumentContent(Uri.parse(SCHEMA_URI_STRING)),
    ) as { $id?: string };
    expect(served.$id).toBe("https://example.test/compose-spec-v2.json");
  });

  test("activation serves the viewer with the active schema", () => {
    const viewer = contentProviders.get("compose-schema") as
      { provideTextDocumentContent(uri: unknown): string } | undefined;
    if (!viewer) {
      expect.unreachable("schema viewer not registered");
      return;
    }
    // VS Code restores an open compose-schema: tab after a window reload;
    // the provider must already serve the active schema then.
    const served = JSON.parse(
      viewer.provideTextDocumentContent(Uri.parse(SCHEMA_URI_STRING)),
    ) as { properties?: Record<string, unknown> };
    expect(served.properties?.services).toBeDefined();
  });

  test("broken cached schema -> bundled schema used, cache cleared, user warned once", () => {
    // A cached schema that no longer compiles is discarded (with a warning)
    // and the bundled schema is used instead. An isolated provider is used
    // (SchemaProvider.create()) so the singleton the extension shares is not
    // polluted with this test's cache state.
    let cachedSchema: string | undefined = JSON.stringify({
      type: "object",
      properties: { a: { type: "no-such-type" } },
    });

    const provider = SchemaProvider.create();
    provider.loadValidator({
      asAbsolutePath: (p: string) => path.join(repo, p),
      globalState: {
        get: () => cachedSchema,
        update: (_key: string, value: string | undefined) => {
          cachedSchema = value;
          return Promise.resolve();
        },
      },
    } as unknown as Parameters<typeof provider.loadValidator>[0]);
    expect(provider.getValidator()).not.toBeNull();
    expect(
      (provider.getSchema()?.properties as Record<string, unknown> | undefined)
        ?.services,
    ).toBeDefined();
    expect(cachedSchema).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });

  // A stale cached schema with autoUpdateDays on: re-activating downloads a
  // fresh schema in the background (fetchJson is mocked). The context's
  // globalState is swapped for a stale-cache fake before each re-activation.
  const staleCacheContext = (): Parameters<typeof activate>[0] => {
    settings.autoUpdateDays = 7;
    return {
      ...context,
      globalState: {
        get: (key: string) =>
          key === SCHEMA_STATE_KEY
            ? "{}"
            : key === SCHEMA_UPDATED_KEY
              ? 0 // epoch: ancient
              : undefined,
        update: async () => {},
      },
    } as unknown as Parameters<typeof activate>[0];
  };

  test("auto-update refreshing an open viewer shows a status bar notice", async () => {
    statusBarMessages.length = 0;
    // The viewer document is pushed after activate()'s synchronous work, so
    // only the asynchronous auto-update path sees it (like a tab left open).
    // The download mock must be set before activate(): the auto-update
    // chain calls fetchJson synchronously (the withProgress stub runs its
    // task immediately).
    vi.mocked(fetchJson).mockResolvedValueOnce({
      $id: "https://example.test/compose-spec-v3.json",
      type: "object",
      properties: { services: { type: "object" } },
    });
    const openViewer = { uri: Uri.parse(SCHEMA_URI_STRING) };
    activate(staleCacheContext());
    textDocuments.push(openViewer);
    try {
      // Flush the auto-update promise chain.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(statusBarMessages).toHaveLength(1);
      expect(statusBarMessages[0]?.message).toContain("auto-updated");
      expect(statusBarMessages[0]?.message).toContain("compose-spec-v3.json");
    } finally {
      textDocuments.splice(textDocuments.indexOf(openViewer), 1);
      delete settings.autoUpdateDays;
    }
  });

  test("auto-update with no viewer open stays silent", async () => {
    statusBarMessages.length = 0;
    vi.mocked(fetchJson).mockResolvedValueOnce({
      $id: "https://example.test/compose-spec-v4.json",
      type: "object",
      properties: { services: { type: "object" } },
    });
    activate(staleCacheContext());
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(statusBarMessages).toHaveLength(0);
      // The download still happened (the update itself is unchanged).
      expect(fetchJson).toHaveBeenCalledTimes(1);
    } finally {
      delete settings.autoUpdateDays;
    }
  });
});

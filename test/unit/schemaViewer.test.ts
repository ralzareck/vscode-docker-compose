/**
 * Tests for the read-only schema viewer (TextDocumentContentProvider under
 * the custom compose-schema: scheme). Runs against the shared vscode mock.
 */
import { describe, expect, test, vi } from "vitest";

import { SchemaViewer, SCHEMA_URI_STRING } from "@src/schema/schemaViewer";
import { textDocuments, Uri } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const uri = Uri.parse(SCHEMA_URI_STRING);

describe("schemaViewer", () => {
  test("serves no content before a schema is set", () => {
    const viewer = new SchemaViewer();
    expect(viewer.provideTextDocumentContent(uri)).toBe("");
  });

  test("serves the pretty-printed schema and fires onDidChange on update", () => {
    const viewer = new SchemaViewer();
    const fired: unknown[] = [];
    viewer.onDidChange((event) => fired.push(event));
    const schema = { properties: { services: { type: "object" } } };
    viewer.setSchema(schema);
    // The single, constant URI: already-open viewers refresh in place.
    // (Compared by string: each Uri.parse() builds fresh functions.)
    expect(fired.map(String)).toEqual([SCHEMA_URI_STRING]);
    const content = viewer.provideTextDocumentContent(uri);
    expect(JSON.parse(content)).toEqual(schema);
    expect(content).toBe(JSON.stringify(schema, null, 2));
  });

  test("clearing the schema empties the served content", () => {
    const viewer = new SchemaViewer();
    viewer.setSchema({ properties: {} });
    viewer.setSchema(null);
    expect(viewer.provideTextDocumentContent(uri)).toBe("");
  });

  test("onDidChange subscriptions can be disposed", () => {
    const viewer = new SchemaViewer();
    const fired: unknown[] = [];
    const subscription = viewer.onDidChange((event) => fired.push(event));
    subscription.dispose();
    viewer.setSchema({ properties: {} });
    expect(fired).toEqual([]);
  });

  test("isOpen() reflects whether a viewer document is open", () => {
    const viewer = new SchemaViewer();
    expect(viewer.isOpen()).toBe(false);
    // Simulate VS Code having a compose-schema: document open (e.g. restored
    // after a window reload), then close it again.
    const openDocument = { uri: Uri.parse(SCHEMA_URI_STRING) };
    textDocuments.push(openDocument);
    try {
      expect(viewer.isOpen()).toBe(true);
    } finally {
      textDocuments.splice(textDocuments.indexOf(openDocument), 1);
    }
    expect(viewer.isOpen()).toBe(false);
  });
});

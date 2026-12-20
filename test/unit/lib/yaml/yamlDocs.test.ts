/**
 * Unit tests for src/lib/yaml/yamlDocs.ts: the per-document YAML AST cache
 * (version-keyed re-parse, URI-keyed entries, close invalidation, the size
 * limit). Uses the shared fakeDoc (distinct URIs per test — the cache is
 * keyed by URI) with the hoisted vi.mock("vscode") stub.
 * Run with `npm test`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as YAML from "yaml";

import {
  YamlDocCache,
  getYamlDoc,
  invalidateYamlDoc,
} from "@src/lib/yaml/yamlDocs";
import { fakeDoc, fileUri } from "@test/stub";
import { MAX_FILE_BYTES } from "@src/lib/constants";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const SMALL = "services:\n  web:\n    image: nginx\n";
const CHANGED = "services:\n  web:\n    image: redis\n";

describe("YamlDocCache", () => {
  beforeEach(() => {
    YamlDocCache.getInstance().clear();
  });

  it("parses a document once and serves the same instance from the cache", () => {
    const cache = new YamlDocCache();
    const doc = fakeDoc(SMALL);
    const first = cache.get(doc);
    expect(first).not.toBeNull();
    expect(cache.get(doc)).toBe(first);
  });

  it("re-parses when the document version changes", () => {
    const cache = new YamlDocCache();
    const doc = fakeDoc(SMALL);
    const first = cache.get(doc);
    const edited = fakeDoc(CHANGED, { version: 2 });
    const second = cache.get(edited);
    expect(second).not.toBe(first);
    expect(
      second?.getIn(["services", "web", "image"], true) as {
        value: string;
      },
    ).toMatchObject({ value: "redis" });
  });

  it("keeps entries for different documents separate (URI-keyed)", () => {
    const cache = new YamlDocCache();
    const docA = fakeDoc(SMALL, { uri: fileUri("/proj/a.yaml") });
    const docB = fakeDoc(CHANGED, { uri: fileUri("/proj/b.yaml") });
    const a = cache.get(docA);
    const b = cache.get(docB);
    expect(
      a?.getIn(["services", "web", "image"], true) as {
        value: string;
      },
    ).toMatchObject({ value: "nginx" });
    expect(
      b?.getIn(["services", "web", "image"], true) as {
        value: string;
      },
    ).toMatchObject({ value: "redis" });
  });

  it("returns null and evicts the entry for an oversized document", () => {
    const cache = new YamlDocCache();
    const big = fakeDoc("x".repeat(MAX_FILE_BYTES + 1));
    expect(cache.get(big)).toBeNull();
    // Still null on the next call (nothing was cached to serve).
    expect(cache.get(big)).toBeNull();
  });

  it("drops the entry for a closed document (invalidate)", () => {
    const cache = new YamlDocCache();
    const doc = fakeDoc(SMALL);
    const first = cache.get(doc);
    cache.invalidate(doc);
    const second = cache.get(doc);
    // Re-parsed: a fresh document object, not the cached instance.
    expect(second).not.toBe(first);
  });

  it("clears every entry (clear)", () => {
    const cache = new YamlDocCache();
    cache.get(fakeDoc(SMALL, { uri: fileUri("/proj/a.yaml") }));
    cache.get(fakeDoc(CHANGED, { uri: fileUri("/proj/b.yaml") }));
    cache.clear();
    // After a clear, same-version documents are parsed again (new instances).
    const docA = fakeDoc(SMALL, { uri: fileUri("/proj/a.yaml") });
    expect(cache.get(docA)).not.toBeNull();
  });

  it("tolerates YAML with parse errors by returning the error document", () => {
    const cache = new YamlDocCache();
    const broken = fakeDoc("services: [unclosed\n");
    const yamlDoc = cache.get(broken);
    // The `yaml` package reports errors on the document instead of throwing;
    // the cache must not crash on it.
    expect(yamlDoc).not.toBeNull();
    expect(yamlDoc?.errors.length ?? 0).toBeGreaterThan(0);
  });

  it("produces documents that keep aliases under merge keys (merge: true)", () => {
    const cache = new YamlDocCache();
    const text = "base: &b\n  image: nginx\nsrv:\n  <<: *b\n";
    const yamlDoc = cache.get(fakeDoc(text));
    expect(yamlDoc).not.toBeNull();
    // The merge key survives as a scalar with source "<<" (the anchor
    // navigation relies on aliases not being resolved away).
    const srv = yamlDoc?.getIn(["srv"], true) as {
      items: Array<{ key: { source?: string } }>;
    };
    expect(srv.items.some((pair) => pair.key?.source === "<<")).toBe(true);
  });

  it("parses to the same AST class the validation pipeline expects", () => {
    const cache = new YamlDocCache();
    const yamlDoc = cache.get(fakeDoc(SMALL));
    expect(YAML.isDocument(yamlDoc)).toBe(true);
  });
});

describe("getYamlDoc / invalidateYamlDoc (free functions)", () => {
  beforeEach(() => {
    YamlDocCache.getInstance().clear();
  });

  it("routes through the shared cache instance", () => {
    const doc = fakeDoc(SMALL, { uri: fileUri("/proj/shared.yaml") });
    const first = getYamlDoc(doc);
    expect(getYamlDoc(doc)).toBe(first);
  });

  it("invalidateYamlDoc drops the shared cache entry for the document", () => {
    const doc = fakeDoc(SMALL, { uri: fileUri("/proj/close.yaml") });
    const first = getYamlDoc(doc);
    invalidateYamlDoc(doc);
    expect(getYamlDoc(doc)).not.toBe(first);
  });
});

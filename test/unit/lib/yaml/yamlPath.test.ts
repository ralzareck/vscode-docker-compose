/**
 * Unit tests for src/lib/yaml/yamlPath.ts: the string value of a YAML key
 * node (scalar value, null value -> raw source, alias source, non-scalar
 * keys). pathAtOffset/nodeAtOffset are covered indirectly by the hover,
 * completion and definition suites. Run with `npm test`.
 */
import { describe, it, expect } from "vitest";
import * as YAML from "yaml";

import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";
import { keyValue } from "@src/lib/yaml/yamlPath";

/** Parse a document and return the key node of the map at the root level. */
function rootKeyOf(text: string): YAML.ParsedNode | null {
  const yamlDoc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
  if (!YAML.isMap(yamlDoc.contents)) {
    return null;
  }
  return yamlDoc.contents.items[0]?.key ?? null;
}

describe("keyValue", () => {
  it("returns the string value of a plain scalar key", () => {
    const key = rootKeyOf("services:\n  web: {}\n");
    expect(keyValue(key)).toBe("services");
  });

  it("returns the raw source for a key with a null value", () => {
    // `~:` — the key resolves to null, the source text is "~".
    const key = rootKeyOf("~: value\n");
    expect(keyValue(key)).toBe("~");
  });

  it("returns the source of an alias key (source excludes the *)", () => {
    const text = "base: &b x\n*b : value\n";
    const yamlDoc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
    if (!YAML.isMap(yamlDoc.contents)) {
      throw new Error("expected a root map");
    }
    const aliasPair = yamlDoc.contents.items[1];
    // The yaml package's Alias.source carries the NAME only, no '*' prefix.
    expect(keyValue(aliasPair?.key)).toBe("b");
  });

  it("returns null for a non-scalar (map) key", () => {
    const text = "? {a: b}\n: value\n";
    const yamlDoc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
    if (!YAML.isMap(yamlDoc.contents)) {
      throw new Error("expected a root map");
    }
    const pair = yamlDoc.contents.items[0];
    expect(keyValue(pair?.key)).toBeNull();
  });

  it("returns null for null/undefined input", () => {
    expect(keyValue(null)).toBeNull();
    expect(keyValue(undefined)).toBeNull();
  });
});

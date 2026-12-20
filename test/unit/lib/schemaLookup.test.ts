/**
 * Unit tests for src/lib/schemaLookup.ts: $ref resolution, composition-branch
 * flattening (allOf/oneOf/anyOf) and document-path -> schema-node lookup.
 *
 * Pure logic — schemaLookup.ts has no vscode dependency, so no vscode mock is
 * needed. Most cases run against small handcrafted schemas for precision; one
 * case runs against the real bundled compose-spec.json (the patternProperties
 * regression: the `services` node has only patternProperties, no properties).
 * Run with `npm test`.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as fs from "fs";

import {
  resolveRef,
  branchesOf,
  lookupSchemaPath,
  type SchemaRoot,
} from "@src/lib/schemaLookup";

const repo = path.join(__dirname, "..", "..", "..");

/** The real bundled schema, as the extension loads it. */
const composeSchema: SchemaRoot = JSON.parse(
  fs.readFileSync(path.join(repo, "schemas/compose-spec.json"), "utf8"),
);

describe("resolveRef", () => {
  it("returns the node itself when it has no $ref", () => {
    const node: SchemaRoot = { type: "string" };
    expect(resolveRef(node, {})).toBe(node);
  });

  it("follows a local $ref chain until a non-$ref node", () => {
    const target: SchemaRoot = { type: "object" };
    const middle: SchemaRoot = { $ref: "#/$defs/target" };
    const root: SchemaRoot = {
      $defs: { target, middle },
    };
    expect(resolveRef({ $ref: "#/$defs/middle" }, root)).toBe(target);
  });

  it("resolves nested pointer segments", () => {
    const root: SchemaRoot = {
      properties: {
        services: { type: "object", additionalProperties: { type: "object" } },
      },
    };
    const services = root.properties as SchemaRoot;
    expect(resolveRef({ $ref: "#/properties/services" }, root)).toBe(
      services.services,
    );
  });

  it("unescapes ~1 (/) and ~0 (~) in pointer segments", () => {
    const escaped: SchemaRoot = { type: "string" };
    const root: SchemaRoot = { "a/b": escaped, "c~d": { type: "number" } };
    expect(resolveRef({ $ref: "#/a~1b" }, root)).toBe(escaped);
    expect(resolveRef({ $ref: "#/c~0d" }, root)).toEqual({ type: "number" });
  });

  it("returns the node unchanged for non-local $refs (http://...)", () => {
    const node: SchemaRoot = { $ref: "https://example.com/schema.json" };
    expect(resolveRef(node, {})).toBe(node);
  });

  it("returns the node unchanged when $ref is not a string", () => {
    const node = { $ref: 42 } as unknown as SchemaRoot;
    expect(resolveRef(node, {})).toBe(node);
  });

  it("terminates on cyclic $refs (depth-limited, no hang)", () => {
    const root: SchemaRoot = {};
    root.$defs = { loop: { $ref: "#/$defs/loop" } };
    expect(() => resolveRef({ $ref: "#/$defs/loop" }, root)).not.toThrow();
  });

  it("returns null for falsy input", () => {
    expect(resolveRef(null, {})).toBeNull();
    expect(resolveRef(undefined, {})).toBeNull();
  });
});

describe("branchesOf", () => {
  it("returns the node alone when it has no composition keywords", () => {
    const node: SchemaRoot = { type: "string" };
    expect(branchesOf(node, {})).toEqual([node]);
  });

  it("flattens allOf, oneOf and anyOf branches", () => {
    const a: SchemaRoot = { type: "string" };
    const b: SchemaRoot = { type: "number" };
    const c: SchemaRoot = { type: "boolean" };
    const d: SchemaRoot = { type: "null" };
    const node: SchemaRoot = {
      allOf: [a],
      oneOf: [b],
      anyOf: [c, d],
    };
    expect(branchesOf(node, {})).toEqual([node, a, b, c, d]);
  });

  it("resolves $refs inside composition branches", () => {
    const target: SchemaRoot = { type: "string" };
    const root: SchemaRoot = { $defs: { target } };
    const node: SchemaRoot = { oneOf: [{ $ref: "#/$defs/target" }] };
    expect(branchesOf(node, root)).toEqual([node, target]);
  });

  it("deduplicates nodes reached twice through $refs", () => {
    const shared: SchemaRoot = { type: "string" };
    const root: SchemaRoot = { $defs: { shared } };
    const node: SchemaRoot = {
      allOf: [{ $ref: "#/$defs/shared" }],
      anyOf: [shared],
    };
    expect(branchesOf(node, root)).toEqual([node, shared]);
  });

  it("terminates on cyclic compositions", () => {
    const node: SchemaRoot = { oneOf: [] };
    node.oneOf = [node];
    expect(() => branchesOf(node, {})).not.toThrow();
    // node itself + the (deduplicated) self branch.
    expect(branchesOf(node, {})).toEqual([node]);
  });

  it("returns [] for a null node", () => {
    expect(branchesOf(null, {})).toEqual([]);
  });
});

describe("lookupSchemaPath (handcrafted schemas)", () => {
  it("matches an exact properties key", () => {
    const image: SchemaRoot = { type: "string" };
    const schema: SchemaRoot = {
      properties: { services: { properties: { image } } },
    };
    expect(lookupSchemaPath(schema, ["services", "image"])).toBe(image);
  });

  it("matches patternProperties when the branch has no properties (services regression)", () => {
    const service: SchemaRoot = { type: "object" };
    const schema: SchemaRoot = {
      properties: { services: { patternProperties: { "^[a-z]+$": service } } },
    };
    expect(lookupSchemaPath(schema, ["services", "web"])).toBe(service);
  });

  it("prefers an exact properties match over patternProperties", () => {
    const exact: SchemaRoot = { type: "string" };
    const patterned: SchemaRoot = { type: "number" };
    const schema: SchemaRoot = {
      properties: {
        services: {
          properties: { exact },
          patternProperties: { "^e": patterned },
        },
      },
    };
    expect(lookupSchemaPath(schema, ["services", "exact"])).toBe(exact);
  });

  it("ignores invalid regex patterns in patternProperties", () => {
    const service: SchemaRoot = { type: "object" };
    const schema: SchemaRoot = {
      properties: {
        services: {
          patternProperties: { "([": { type: "number" }, "^[a-z]+$": service },
        },
      },
    };
    expect(lookupSchemaPath(schema, ["services", "web"])).toBe(service);
  });

  it("falls back to a schema-valued additionalProperties (x- extension keys)", () => {
    const extension: SchemaRoot = { type: "object" };
    const schema: SchemaRoot = {
      properties: { services: { additionalProperties: extension } },
    };
    expect(lookupSchemaPath(schema, ["services", "x-custom"])).toBe(extension);
  });

  it("does not use a boolean additionalProperties as a schema", () => {
    const schema: SchemaRoot = {
      properties: { services: { additionalProperties: false } },
    };
    expect(lookupSchemaPath(schema, ["services", "web"])).toBeNull();
  });

  it("descends into array items for numeric segments", () => {
    const port: SchemaRoot = { type: "string" };
    const schema: SchemaRoot = {
      properties: { ports: { type: "array", items: port } },
    };
    expect(lookupSchemaPath(schema, ["ports", 0])).toBe(port);
  });

  it("returns null for a numeric segment on a non-array schema", () => {
    const schema: SchemaRoot = { properties: { name: { type: "string" } } };
    expect(lookupSchemaPath(schema, ["name", 0])).toBeNull();
  });

  it("returns null for a missing key", () => {
    const schema: SchemaRoot = { properties: { services: { type: "object" } } };
    expect(lookupSchemaPath(schema, ["services", "web", "image"])).toBeNull();
  });

  it("resolves a $ref at the end of the path", () => {
    const image: SchemaRoot = { type: "string" };
    const schema: SchemaRoot = {
      $defs: { image },
      properties: { image: { $ref: "#/$defs/image" } },
    };
    expect(lookupSchemaPath(schema, ["image"])).toBe(image);
  });

  it("expands allOf branches when matching a key in any branch", () => {
    const image: SchemaRoot = { type: "string" };
    const schema: SchemaRoot = {
      properties: {
        service: {
          allOf: [{ properties: { image } }, { properties: { restart: {} } }],
        },
      },
    };
    expect(lookupSchemaPath(schema, ["service", "image"])).toBe(image);
    expect(lookupSchemaPath(schema, ["service", "restart"])).toEqual({});
  });
});

describe("lookupSchemaPath (real bundled schema)", () => {
  it("resolves services.<name> through patternProperties + $ref", () => {
    const service = lookupSchemaPath(composeSchema, ["services", "web"]);
    expect(service).not.toBeNull();
    // $defs.service has no "type": it composes via allOf + properties.
    expect(service?.properties).toBeDefined();
    expect(service?.allOf).toBeDefined();
  });

  it("resolves a full path down to a scalar property (allOf expansion)", () => {
    const image = lookupSchemaPath(composeSchema, ["services", "web", "image"]);
    expect(image).not.toBeNull();
    expect(image?.type).toBe("string");
  });

  it("resolves array items through numeric segments", () => {
    const port = lookupSchemaPath(composeSchema, [
      "services",
      "web",
      "ports",
      0,
    ]);
    expect(port).not.toBeNull();
  });
});

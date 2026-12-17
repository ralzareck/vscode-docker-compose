/**
 * Tests for the hover pipeline in src/lib (pure functions, with a minimal
 * vscode stub for the logging configuration): cursor path resolution
 * (yamlPath), schema lookup (schemaLookup), per-node documentation
 * (nodeLookup) and the rendered Markdown (hover).
 *
 * Parses a sample compose file into a YAML AST, "hovers" at the offsets of
 * specific keys and values, and checks the resolved schema path and the
 * rendered Markdown (description, type, allowed values). Run with `npm test`.
 */
import { describe, test, expect, vi } from "vitest";
import * as path from "path";
import * as fs from "fs";
import * as YAML from "yaml";

import { pathAtOffset } from "@src/lib/yaml/yamlPath";
import { lookupSchemaPath } from "@src/lib/schemaLookup";
import { getNodeTypes, getNodeAllowedValues } from "@src/lib/nodeLookup";
import { buildHoverText } from "@src/features/hover/hoverUtils";
import { SAMPLE_HOVER } from "@test/samples";

const repo = path.join(__dirname, "..", "..");

// The real bundled schema is used, so $defs/$ref/oneOf resolution is tested.
const schema = JSON.parse(
  fs.readFileSync(path.join(repo, "schemas/compose-spec.json"), "utf8"),
);

// The hover modules pull in ./logging, which reads the vscode configuration:
// a minimal vscode stub must be installed BEFORE the modules are loaded.
vi.mock("vscode", () => {
  // Lines written to the output channel (activation / logging tests).
  const logLines: string[] = [];
  return {
    logLines,
    workspace: { getConfiguration: () => ({ get: () => "INFO" }) },
    window: {
      // LogOutputChannel (createOutputChannel(name, { log: true })): the level
      // methods record in the same "[ts] [LEVEL] message" format lib/logging's
      // appendLine uses, so the log-content assertions see one uniform stream.
      createOutputChannel: () => ({
        appendLine(line: string) {
          logLines.push(line);
        },
        trace(message: string) {
          logLines.push(`[${new Date().toISOString()}] [TRACE] ${message}`);
        },
        debug(message: string) {
          logLines.push(`[${new Date().toISOString()}] [DEBUG] ${message}`);
        },
        info(message: string) {
          logLines.push(`[${new Date().toISOString()}] [INFO] ${message}`);
        },
        warn(message: string) {
          logLines.push(`[${new Date().toISOString()}] [WARN] ${message}`);
        },
        error(message: string) {
          logLines.push(`[${new Date().toISOString()}] [ERROR] ${message}`);
        },
        show() {},
        dispose() {},
      }),
    },
  };
});

/**
 * Offset of the nth (1-based) occurrence of `needle` in `text`.
 * @param text The document text.
 * @param needle The string to hover over.
 * @param occurrence The 1-based occurrence of the needle to hover over.
 * @returns The offset of the occurrence, or -1 if not found.
 */
function offsetOf(text: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, index + 1);
  }
  return index;
}

/**
 * Simulate a hover just inside the token: return path segments + hover text.
 * @param text The document text.
 * @param needle The string to hover over.
 * @param occurrence The 1-based occurrence of the needle to hover over.
 * @returns The path segments and hover text, or null if not found.
 */
function hoverAt(
  text: string,
  needle: string,
  occurrence = 1,
): { segments: Array<string | number> | null; text: string | null } {
  const doc = YAML.parseDocument(text, { keepSourceTokens: true });
  const segments = pathAtOffset(doc, offsetOf(text, needle, occurrence) + 1);
  const node = segments ? lookupSchemaPath(schema, segments) : null;
  // The provider passes the schema root as third argument so getNodeTypes can
  // resolve $ref branches; mirror that here.
  return { segments, text: buildHoverText(node, segments || [], schema) };
}

describe("Test hover provider", () => {
  // Top-level key resolves to the schema's root `services` property.
  test("hover on services -> path", () => {
    const top = hoverAt(SAMPLE_HOVER, "services:");
    expect(top.segments).toBeInstanceOf(Array);
    expect(top.segments && top.segments.join(".")).toBe("services");
  });

  test("hover on services -> description", () => {
    const top = hoverAt(SAMPLE_HOVER, "services:");
    expect(top.text).toBeDefined();
    expect(top.text).toMatch(/^\*\*`services`\*\*/i);
    expect(top.text).toMatch(/\*Type\*: `object`/i);
  });

  // Nested key resolves through the full document path.
  test("hover on image -> path", () => {
    const image = hoverAt(SAMPLE_HOVER, "image:");
    expect(image.segments).toBeInstanceOf(Array);
    expect(image.segments && image.segments.join(".")).toBe(
      "services.web.image",
    );
  });

  test("hover on image -> description", () => {
    const image = hoverAt(SAMPLE_HOVER, "image:");
    expect(image.text).toBeDefined();
    expect(image.text).toMatch(/^\*\*`image`\*\*/i);
    expect(image.text).toMatch(/\*Type\*: `string`/i);
  });

  // Deeper nesting (services.web.build.context).
  test("hover on build.context -> path", () => {
    const context = hoverAt(SAMPLE_HOVER, "context:");
    expect(context.segments).toBeInstanceOf(Array);
    expect(context.segments && context.segments.join(".")).toBe(
      "services.web.build.context",
    );
  });

  test("hover on build.context -> description", () => {
    const context = hoverAt(SAMPLE_HOVER, "context:");
    expect(context.text).toBeDefined();
    expect(context.text).toMatch(/^\*\*`context`\*\*/i);
    expect(context.text).toMatch(/\*Type\*: `string`/i);
  });

  // Enum value: path resolves to the condition property and the hover lists
  // the allowed values (oneOf/const in the schema).
  test("hover on enum value -> path includes condition", () => {
    const condition = hoverAt(SAMPLE_HOVER, "service_healthy");
    expect(condition.segments).toBeInstanceOf(Array);
    expect(condition.segments && condition.segments.join(".")).toBe(
      "services.web.depends_on.db.condition",
    );
  });

  test("hover on enum value -> shows allowed values", () => {
    const condition = hoverAt(SAMPLE_HOVER, "service_healthy");
    expect(condition.text).toBeDefined();
    expect(condition.text).toMatch(/^\*\*`condition`\*\*/i);
    expect(condition.text).toMatch(/\*Type\*: `string`/i);
    expect(condition.text).toMatch(
      /\*Allowed values\*: `service_started`, `service_healthy`, `service_completed_successfully`/,
    );
  });

  // List items contribute a numeric segment to the path.
  test("hover on ports list item -> path includes index", () => {
    const seqItem = hoverAt(SAMPLE_HOVER, '"8080:80"');
    expect(seqItem.segments).toBeInstanceOf(Array);
    expect(seqItem.segments).toContain(0);
    expect(seqItem.segments && seqItem.segments.join(".")).toBe(
      "services.web.ports.0",
    );
  });

  test("hover on ports list item -> text", () => {
    const seqItem = hoverAt(SAMPLE_HOVER, '"8080:80"');
    expect(seqItem.text).toBeDefined();
    expect(seqItem.text).toMatch(/^\*\*`ports`\*\*/i);
    expect(seqItem.text).toMatch(/\*Type\*: `number` \| `string` \| `object`/i);
  });

  // x-extension keys resolve via the additionalProperties fallback.
  test("hover on x- extension key -> resolves", () => {
    const xKey = hoverAt(SAMPLE_HOVER, "x-custom");
    expect(xKey.segments).toBeInstanceOf(Array);
    expect(xKey.segments && xKey.segments.join(".")).toBe("x-custom");
    expect(xKey.text).toBeDefined();
    expect(xKey.text).toMatch(/^\*\*`x-custom`\*\*/i);
    expect(xKey.text).not.toMatch(/^\*Type\*/i);
    expect(xKey.text).not.toMatch(/^\*Allowed values\*/i);
  });

  test("hover on driver value -> description or enum", () => {
    const driver = hoverAt(SAMPLE_HOVER, "bridge");
    expect(driver.segments).toBeInstanceOf(Array);
    expect(driver.segments && driver.segments.join(".")).toBe(
      "networks.frontend.driver",
    );
    expect(driver.text).toBeDefined();
    expect(driver.text).toMatch(/^\*\*`driver`\*\*/i);
    expect(driver.text).toMatch(/\*Type\*: `string`/i);
  });

  test("hover on top-level scalar -> text", () => {
    const bogus = hoverAt(SAMPLE_HOVER, "name: my-stack");
    expect(bogus.segments).toBeInstanceOf(Array);
    expect(bogus.segments && bogus.segments.join(".")).toBe("name");
    expect(bogus.text).toBeDefined();
    expect(bogus.text).toMatch(/^\*\*`name`\*\*/i);
    expect(bogus.text).toMatch(/\*Type\*: `string`/i);
  });

  test("path at doc start -> non-null", () => {
    const outside = (() => {
      const doc = YAML.parseDocument(SAMPLE_HOVER, { keepSourceTokens: true });
      return pathAtOffset(doc, 0);
    })();
    expect(outside).toBeInstanceOf(Array);
  });
});

describe("Test lib/hover/buildHoverText", () => {
  // Regression: an all-numeric path (hovering a sequence item itself) used to
  // render the title as the literal string "undefined" because the `if
  // (displayPath)` guard was always true for arrays.
  test("all-numeric path -> no `undefined` title", () => {
    const listItemHover = buildHoverText({ type: "string" }, [0], schema);
    expect(listItemHover).toBeDefined();
    expect(listItemHover).not.toMatch(/undefined/);
  });

  test("all-numeric path -> still shows the type", () => {
    const listItemHover = buildHoverText({ type: "string" }, [0], schema);
    expect(listItemHover).toBeDefined();
    expect(listItemHover).toMatch(/\*Type\*.*`string`/);
  });
});

describe("Test lib/nodeLookup/getNodeTypes", () => {
  test("getNodeTypes -> flattens nested type arrays", () => {
    const nodeTypes = getNodeTypes(
      { oneOf: [{ type: ["boolean", "string"] }] },
      schema,
    );
    expect(nodeTypes).toEqual(["boolean", "string"]);
  });

  // oneOf branches that are $refs must be resolved through the schema root.
  test("getNodeTypes -> resolves oneOf $ref branches via root", () => {
    const refRoot = {
      $defs: { b: { type: "boolean" }, s: { type: "string" } },
    };
    const nodeTypes = getNodeTypes(
      { oneOf: [{ $ref: "#/$defs/b" }, { $ref: "#/$defs/s" }] },
      refRoot,
    );
    expect(nodeTypes).toEqual(["boolean", "string"]);
  });

  // oneOf branches that contain unknown $refs must be ignored.
  test("getNodeTypes -> ignores unresolvable $ref branches", () => {
    const refRoot = {
      $defs: { b: { type: "boolean" }, s: { type: "string" } },
    };
    const nodeTypes = getNodeTypes(
      { oneOf: [{ $ref: "#/$defs/missing" }] },
      refRoot,
    );
    expect(nodeTypes).toBeInstanceOf(Array);
    expect(nodeTypes).toHaveLength(0);
  });
});

describe("Test lib/nodeLookup/getNodeAllowedValues", () => {
  // Multi-line "Options include" descriptions: the `s` flag lets the pattern
  // span line breaks (single-line descriptions were matched before).
  test("getNodeAllowedValues -> transform Options include description into allowed values", () => {
    const multilineValues = getNodeAllowedValues({
      description:
        "The restart policy.\n Options include: 'no', 'always', 'on-failure'.",
    });
    expect(multilineValues).toContain("no");
    expect(multilineValues).toContain("always");
    expect(multilineValues).toContain("on-failure");
  });
});

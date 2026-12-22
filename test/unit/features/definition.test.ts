/**
 * Tests for the YAML anchors/aliases navigation (definition + references
 * providers, backed by @src/lib/yaml/yamlAnchors) and for the merge-tag hover
 * (!override / !reset) in the hover provider.
 *
 * The providers run against fake documents (test/stub.ts) parsed through the
 * shared YamlDocCache; each test uses a distinct URI so cache entries never
 * collide (fake documents all report version 1).
 */
import { describe, expect, test, vi } from "vitest";
import * as path from "path";
import * as YAML from "yaml";

import {
  aliasAtOffset,
  anchorAtOffset,
  anchorTokenStart,
  collectAliasUses,
  collectAnchors,
} from "@src/lib/yaml/yamlAnchors";
import { nodeAtOffset } from "@src/lib/yaml/yamlPath";
import { DefinitionProvider } from "@src/features/definition/definitionProvider";
import { ReferencesProvider } from "@src/features/definition/referencesProvider";
import { HoverProvider } from "@src/features/hover/hoverProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";
import { fakeDoc, fileUri } from "@test/stub";
import { MarkdownString, Position } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

/** Sample compose file exercising anchors, merge keys and both tags. */
const TEXT = `services:
  base: &base
    image: nginx
    restart: !override always
  web:
    <<: *base
    image: !reset null
  web2: *base
  web3:
    extends: *base
`;

/** Offset of the nth (1-based) occurrence of `needle`. */
function offsetOf(needle: string, occurrence = 1): number {
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = TEXT.indexOf(needle, index + 1);
  }
  if (index < 0) {
    throw new Error(`not found: ${needle} #${occurrence}`);
  }
  return index;
}

/** A fake document with a per-test URI (the AST cache is keyed by URI). */
function docFor(name: string, text = TEXT) {
  return fakeDoc(text, { uri: fileUri(`/proj/${name}/compose.yaml`) });
}

/** The parsed sample document, as the lib functions expect it. */
function parse(text = TEXT): YAML.Document.Parsed {
  return YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
}

describe("yamlAnchors (lib)", () => {
  const yamlDoc = parse();

  test("collectAnchors finds the &base definition", () => {
    const anchors = collectAnchors(yamlDoc);
    expect([...anchors.keys()]).toEqual(["base"]);
    const node = anchors.get("base");
    if (!node?.range) {
      expect.unreachable("base anchor not found");
      return;
    }
    expect(node.anchor).toBe("base");
    // The &base token is OUTSIDE the node range (the yaml package starts the
    // range at the anchored content).
    expect(TEXT.slice(node.range[0], node.range[1])).not.toContain("&");
  });

  test("collectAliasUses lists every *name use, merge keys flagged", () => {
    const uses = collectAliasUses(yamlDoc);
    expect(uses.map((u) => u.name)).toEqual(["base", "base", "base"]);
    expect(uses[0]).toMatchObject({ isMerge: true, start: offsetOf("*base") });
    expect(uses[1]).toMatchObject({
      isMerge: false,
      start: offsetOf("*base", 2),
    });
    expect(uses[2]).toMatchObject({
      isMerge: false,
      start: offsetOf("*base", 3),
    });
  });

  test("aliasAtOffset finds the use under the cursor", () => {
    const use = aliasAtOffset(yamlDoc, offsetOf("*base", 2) + 1);
    expect(use).toMatchObject({ name: "base", isMerge: false });
    expect(aliasAtOffset(yamlDoc, 0)).toBeNull();
  });

  test("anchorTokenStart locates the &name token with word boundaries", () => {
    const node = collectAnchors(yamlDoc).get("base");
    if (!node?.range) {
      expect.unreachable("base anchor not found");
      return;
    }
    expect(anchorTokenStart(TEXT, "base", node.range[0])).toBe(
      offsetOf("&base"),
    );
    // &base must not match inside &base2.
    const text2 = "a: &base2\n  x: 1\nb: *base2\n";
    expect(anchorTokenStart(text2, "base", text2.length)).toBeNull();
    expect(anchorTokenStart(text2, "base2", text2.length)).toBe(3);
  });

  test("anchorAtOffset resolves the anchor from token or content", () => {
    const onToken = anchorAtOffset(yamlDoc, offsetOf("&base"), TEXT);
    expect(onToken).toMatchObject({ name: "base" });
    const onContent = anchorAtOffset(yamlDoc, offsetOf("image: nginx"), TEXT);
    expect(onContent).toMatchObject({ name: "base" });
    expect(anchorAtOffset(yamlDoc, 0, TEXT)).toBeNull();
  });

  test("nodeAtOffset resolves the value node from the key-to-value gap (tag token)", () => {
    // The !override token sits after the key's range and before the value's.
    const node = nodeAtOffset(yamlDoc, offsetOf("!override") + 2);
    expect(node?.tag).toBe("!override");
    // Hovering the tagged value itself reports the same tag.
    const onValue = nodeAtOffset(yamlDoc, offsetOf("always"));
    expect(onValue?.tag).toBe("!override");
    // A plain value has no merge tag.
    expect(nodeAtOffset(yamlDoc, offsetOf("nginx"))?.tag).toBeFalsy();
  });
});

describe("definition & references providers", () => {
  const definitionProvider = new DefinitionProvider();
  const referencesProvider = new ReferencesProvider();

  /** The text a location's range covers in the sample document. */
  const slice = (
    document: ReturnType<typeof docFor>,
    location: unknown,
  ): string => {
    const range = (location as { range: { start: Position; end: Position } })
      .range;
    // The fake document's offsetAt takes a {line, character} pair; the
    // TextDocument type declares vscode.Position, hence the casts.
    const at = (position: { line: number; character: number }) =>
      document.offsetAt(
        position as unknown as Parameters<typeof document.offsetAt>[0],
      );
    return TEXT.slice(at(range.start), at(range.end));
  };

  test("definition on an alias jumps to the &name anchor token", () => {
    const document = docFor("def");
    const location = definitionProvider.provideDefinition(
      document,
      document.positionAt(offsetOf("*base", 3) + 2),
    );
    expect(location).not.toBeNull();
    expect(slice(document, location)).toBe("&base");
  });

  test("definition off an alias is null", () => {
    const document = docFor("def-none");
    expect(
      definitionProvider.provideDefinition(
        document,
        document.positionAt(offsetOf("nginx")),
      ),
    ).toBeNull();
  });

  test("references on the &base anchor lists every alias use", () => {
    const document = docFor("refs");
    const locations = referencesProvider.provideReferences(
      document,
      document.positionAt(offsetOf("&base") + 1),
      { includeDeclaration: true },
    );
    expect(locations).toHaveLength(4); // declaration + 3 uses
    const texts = locations.map((l) => slice(document, l));
    expect(texts[0]).toBe("&base");
    expect(texts.slice(1)).toEqual(["*base", "*base", "*base"]);
  });

  test("references without the declaration omit it", () => {
    const document = docFor("refs-nodecl");
    const locations = referencesProvider.provideReferences(
      document,
      document.positionAt(offsetOf("&base") + 1),
      { includeDeclaration: false },
    );
    expect(locations).toHaveLength(3);
  });

  test("references off an anchor are empty", () => {
    const document = docFor("refs-none");
    // The web2 KEY is neither on the &base token nor inside the anchored
    // node's range (unlike the anchored content itself, e.g. nginx, which
    // counts as being on the anchor).
    expect(
      referencesProvider.provideReferences(
        document,
        document.positionAt(offsetOf("web2")),
        { includeDeclaration: true },
      ),
    ).toEqual([]);
  });
});

describe("merge-tag hover", () => {
  // A real schema provider loading the bundled schema, like extension.test.
  const schemaProvider = SchemaProvider.create();
  schemaProvider.loadValidator({
    asAbsolutePath: (p: string) => path.join(repo, p),
    globalState: { get: () => undefined, update: async () => {} },
  } as unknown as Parameters<typeof schemaProvider.loadValidator>[0]);
  const hoverProvider = new HoverProvider(schemaProvider);

  const hoverAt = (name: string, offset: number): string | null => {
    const document = docFor(name);
    const hover = hoverProvider.provideHover(
      document,
      document.positionAt(offset),
    );
    if (!hover) {
      return null;
    }
    const contents = hover.contents as unknown;
    const markdown = Array.isArray(contents) ? contents[0] : contents;
    return markdown instanceof MarkdownString
      ? markdown.value
      : String(markdown);
  };

  test("hovering a !override value explains the merge semantics", () => {
    const text = hoverAt("hover-override", offsetOf("always"));
    expect(text).toContain("`!override`");
    expect(text).toContain("replaces");
  });

  test("hovering the !override tag token itself also works", () => {
    // The tag token sits in the key-to-value gap, outside the value's range.
    const text = hoverAt("hover-override-tag", offsetOf("!override") + 2);
    expect(text).toContain("`!override`");
  });

  test("hovering a !reset value explains the reset semantics", () => {
    const text = hoverAt("hover-reset", offsetOf("null"));
    expect(text).toContain("`!reset`");
    expect(text).toContain("clears");
  });

  test("hover without a merge tag is unchanged (schema docs only)", () => {
    const text = hoverAt("hover-plain", offsetOf("nginx"));
    expect(text).toContain("`image`");
    expect(text).not.toContain("!override");
    expect(text).not.toContain("!reset");
  });
});

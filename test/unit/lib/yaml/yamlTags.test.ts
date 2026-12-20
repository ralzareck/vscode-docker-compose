/**
 * Unit tests for src/lib/yaml/yamlTags.ts: the Compose merge-tag detection
 * (`!override` / `!reset`) and the merge-tag hover Markdown. Pure logic, no
 * vscode dependency. Run with `npm test`.
 */
import { describe, it, expect } from "vitest";

import { composeMergeTag, mergeTagMarkdown } from "@src/lib/yaml/yamlTags";

describe("composeMergeTag", () => {
  it("recognises !override and !reset", () => {
    expect(composeMergeTag("!override")).toBe("!override");
    expect(composeMergeTag("!reset")).toBe("!reset");
  });

  it("rejects other tags", () => {
    expect(composeMergeTag("!!str")).toBeNull();
    expect(composeMergeTag("!Reset")).toBeNull();
    expect(composeMergeTag("!overrides")).toBeNull();
  });

  it("rejects missing tags", () => {
    expect(composeMergeTag(null)).toBeNull();
    expect(composeMergeTag(undefined)).toBeNull();
    expect(composeMergeTag("")).toBeNull();
  });
});

describe("mergeTagMarkdown", () => {
  it("renders a documented tag with its Markdown body", () => {
    const markdown = mergeTagMarkdown("!override");
    expect(markdown.startsWith("**`!override`**")).toBe(true);
    // The body explains the replace-instead-of-merge semantics.
    expect(markdown).toContain("replaces");
  });

  it("renders !reset with its clear semantics", () => {
    const markdown = mergeTagMarkdown("!reset");
    expect(markdown.startsWith("**`!reset`**")).toBe(true);
    expect(markdown).toContain("clears");
  });

  it("renders an undocumented tag as bare bold code", () => {
    expect(mergeTagMarkdown("!custom")).toBe("**`!custom`**");
  });
});

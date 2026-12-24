/**
 * Unit tests for the multi-document YAML detection (lib/yaml/multiDocument.ts):
 * a line-based state machine that finds where a second YAML document starts,
 * so the diagnostic provider can reject multi-document streams the way
 * `docker compose` does instead of silently validating only the first one.
 *
 * Pure string logic — no vscode API involved.
 */
import { describe, expect, test } from "vitest";

import { secondDocumentOffset } from "@src/lib/yaml/multiDocument";

describe("secondDocumentOffset", () => {
  test("single document without a leading marker -> null", () => {
    expect(
      secondDocumentOffset("services:\n  web:\n    image: nginx\n"),
    ).toBeNull();
  });

  test("single document with a leading --- marker -> null", () => {
    expect(
      secondDocumentOffset("---\nservices:\n  web:\n    image: nginx\n"),
    ).toBeNull();
  });

  test("leading --- after comments, blank lines and a directive -> null", () => {
    const text = [
      "# compose file",
      "",
      "%YAML 1.2",
      "---",
      "services:",
      "  web:",
      "    image: nginx",
    ].join("\n");
    expect(secondDocumentOffset(text)).toBeNull();
  });

  test("second document after content -> offset of its --- marker", () => {
    const text =
      "services:\n  web:\n    image: nginx\n---\nservices:\n  db:\n    image: postgres\n";
    // The marker opens line 4 (offset = length of the first three lines).
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n".length,
    );
  });

  test("second document opened without a marker (content after ...) -> its offset", () => {
    const text = "services:\n  web:\n    image: nginx\n...\nservices:\n  db:\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n...\n".length,
    );
  });

  test("--- followed by content on the same line starts a second document", () => {
    const text = "services:\n  web:\n    image: nginx\n--- foo: bar\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n".length,
    );
  });

  test("comments between documents do not hide the second marker", () => {
    const text =
      "services:\n  web:\n    image: nginx\n# a comment\n---\nservices:\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n# a comment\n".length,
    );
  });

  test("---- (four dashes) is not a document marker", () => {
    expect(secondDocumentOffset("services:\n  web:\n----\n")).toBeNull();
  });

  test("indented --- inside a block scalar is not a marker", () => {
    const text = [
      "services:",
      "  web:",
      "    labels: |",
      "      ---",
      "      not a document",
    ].join("\n");
    expect(secondDocumentOffset(text)).toBeNull();
  });

  test("--- with trailing spaces is still a marker", () => {
    const text = "services:\n  web:\n    image: nginx\n---   \nfoo: bar\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n".length,
    );
  });

  test("empty and blank input -> null", () => {
    expect(secondDocumentOffset("")).toBeNull();
    expect(secondDocumentOffset("\n\n\n")).toBeNull();
    expect(secondDocumentOffset("# only a comment\n")).toBeNull();
  });

  test("CRLF line endings are handled", () => {
    const text =
      "services:\r\n  web:\r\n    image: nginx\r\n---\r\nfoo: bar\r\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\r\n  web:\r\n    image: nginx\r\n".length,
    );
  });

  test("a single trailing --- with no following content is still a second (empty) document", () => {
    // docker compose rejects "---" at the end too (two documents, the second empty).
    const text = "services:\n  web:\n    image: nginx\n---\n";
    expect(secondDocumentOffset(text)).toBe(
      "services:\n  web:\n    image: nginx\n".length,
    );
  });
});

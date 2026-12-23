/**
 * Shared test doubles: a fake Uri and a fake TextDocument exposing just what
 * the extension and providers use, including a real offset -> line/character
 * conversion (positionAt) so diagnostics can be checked against exact lines.
 */
import type { TextDocument } from "vscode";

/** Minimal stand-in for vscode.Uri with the members the code reads. */
export interface FakeUri {
  fsPath: string;
  scheme: string;
  toString(): string;
}

/**
 * Fake Uri with the fields the extension reads (fsPath, scheme) plus a
 * toString() for the URI-keyed caches.
 * @param fsPath The file system path.
 * @param scheme The URI scheme (default `file`).
 * @returns A fake Uri.
 */
export function fileUri(fsPath: string, scheme = "file"): FakeUri {
  return { fsPath, scheme, toString: () => `file://${fsPath}` };
}

/**
 * Build a fake TextDocument. The result is cast to vscode.TextDocument so it
 * can be passed to the provider functions; only the members they actually
 * read are implemented.
 * @param text The document text.
 * @param overrides Optional properties to override the defaults.
 * @returns A fake TextDocument.
 */
export function fakeDoc(
  text: string,
  overrides: Record<string, unknown> = {},
): TextDocument {
  const lines = text.split("\n");
  const lineStarts: number[] = [];
  let pos = 0;
  for (const line of lines) {
    lineStarts.push(pos);
    pos += line.length + 1;
  }
  const offsetAt = (position: { line: number; character: number }): number => {
    const line = Math.min(Math.max(position.line, 0), lines.length - 1);
    const character = Math.min(
      Math.max(position.character, 0),
      lines[line]?.length ?? 0,
    );
    return (lineStarts[line] ?? 0) + character;
  };
  return Object.assign(
    {
      languageId: "docker-compose",
      fileName: "/proj/compose.yaml",
      uri: fileUri("/proj/compose.yaml"),
      version: 1,
      // Faithful to vscode.TextDocument: without a range the whole text, with
      // one the slice it covers (the code action provider reads the exact key
      // token this way to detect its quoting style).
      getText: (range?: {
        start: { line: number; character: number };
        end: { line: number; character: number };
      }) =>
        range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text,
      positionAt(offset: number) {
        let lo = 0,
          hi = lineStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (lineStarts[mid] <= offset) lo = mid;
          else hi = mid - 1;
        }
        return { line: lo, character: offset - lineStarts[lo] };
      },
      offsetAt,
    },
    overrides,
  ) as unknown as TextDocument;
}

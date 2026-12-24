/**
 * Detection of multi-document YAML streams. Docker Compose rejects files
 * that contain more than one YAML document ("expected a single document in
 * the stream"), but the `yaml` package's parseDocument() silently validates
 * only the first one — so a second document would hide errors from the user
 * while `docker compose` fails on the same file. The diagnostic provider
 * uses this scan to report the second document instead.
 *
 * The scan is a line-based heuristic, deliberately independent of the YAML
 * parser: document markers (`---`, `...`) are only honoured at column 0,
 * which keeps indented `---` lines inside block scalars or nested mappings
 * out of the picture.
 */

/** A column-0 `---` optionally followed by content on the same line. */
const DOC_START = /^---($|\s)/;

/** A column-0 `...` document-end marker. */
const DOC_END = /^\.\.\.($|\s)/;

/** A column-0 `%YAML`/`%TAG` directive (only valid before the first marker). */
const DIRECTIVE = /^%/;

/**
 * Find the offset at which a second YAML document starts.
 *
 * State machine over the lines of the text:
 * - before any content, a column-0 `---` is the first document's opening
 *   marker (it may legitimately follow blank lines, comments or directives);
 * - once content has begun (or after a `...` terminator), another column-0
 *   `---` or any non-comment content means a second document begins here.
 * @param text The YAML text to scan.
 * @returns The offset of the line opening the second document, or null when
 *   the text contains a single document.
 */
export function secondDocumentOffset(text: string): number | null {
  // "before": no content yet ("---" opens the first document).
  // "first": the first document has begun.
  // "after": a "..." document-end marker was seen.
  let state: "before" | "first" | "after" = "before";
  let offset = 0;
  for (const line of text.split("\n")) {
    if (DOC_START.test(line)) {
      if (state === "before") {
        state = "first";
      } else {
        // A marker after content (or after "...") starts document #2.
        return offset;
      }
    } else if (DOC_END.test(line)) {
      // "..." ends the current document; a stray one elsewhere is ignored.
      if (state === "first") {
        state = "after";
      }
    } else if (
      line.trim() === "" ||
      /^\s*#/.test(line) ||
      DIRECTIVE.test(line)
    ) {
      // Blank lines, comments and directives never carry content.
    } else if (state === "after") {
      // Content after the first document's "..." terminator.
      return offset;
    } else {
      // First real content line: the first document has begun.
      state = "first";
    }
    offset += line.length + 1; // +1 for the newline consumed by split().
  }
  return null;
}

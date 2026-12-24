/**
 * Jinja-style template handling for compose files that are rendered before
 * `docker compose` reads them (Ansible `template` sources, Portainer,
 * cookiecutter, ...). Inline `{{ ... }}` / `{% ... %}` / `{# ... #}` tokens
 * are not valid YAML where they start a value, and even where they parse
 * they fail the schema's type checks.
 *
 * The fix is a length-preserving substitution: every template span is
 * replaced by a placeholder of the EXACT same character length, so the
 * substituted text parses to a document whose node ranges are identical to
 * the original coordinates. Validation, hover, completion and symbols can
 * all work on the substituted document without any offset remapping, while
 * `spans` lets diagnostic filtering drop the errors that point at templated
 * content.
 */

/**
 * Kind of templated token. The Jinja token kinds (value interpolation,
 * control statement, comment) plus Compose's own `${VAR}` interpolation,
 * which goes through the same length-preserving substitution machinery
 * (see @src/lib/template/interpolation).
 */
export type TemplateSpanKind =
  "expression" | "statement" | "comment" | "interpolation";

/**
 * A half-open [start, end) range in the ORIGINAL text covering one Jinja
 * token, delimiters included. An unterminated token (no closer on its line)
 * extends to the end of its line.
 */
export interface TemplateSpan {
  start: number;
  end: number;
  kind: TemplateSpanKind;
}

/** Delimiters recognized as template tokens, in scan order. */
const DELIMITERS: ReadonlyArray<
  Readonly<{ open: string; close: string; kind: TemplateSpanKind }>
> = [
  { open: "{{", close: "}}", kind: "expression" },
  { open: "{%", close: "%}", kind: "statement" },
  { open: "{#", close: "#}", kind: "comment" },
];

/**
 * Scan text for Jinja tokens. Delimiters are recognized regardless of YAML
 * quoting (a quoted `"{{ x }}"` is still rendered by the template engine),
 * and an unterminated token is reported up to the end of its line so one
 * typo cannot swallow the rest of the document.
 * @param text The raw document text.
 * @returns The token spans in document order, non-overlapping.
 */
export function findTemplateSpans(text: string): TemplateSpan[] {
  const spans: TemplateSpan[] = [];
  let from = 0;
  while (from <= text.length) {
    let next: { open: number; close: string; kind: TemplateSpanKind } | null =
      null;
    for (const delimiter of DELIMITERS) {
      const at = text.indexOf(delimiter.open, from);
      if (at !== -1 && (next === null || at < next.open)) {
        next = { open: at, close: delimiter.close, kind: delimiter.kind };
      }
    }
    if (!next) {
      break;
    }
    const lineEnd = text.indexOf("\n", next.open);
    const limit = lineEnd === -1 ? text.length : lineEnd;
    const closeAt = text.indexOf(next.close, next.open + next.close.length);
    const end =
      closeAt !== -1 && closeAt < limit ? closeAt + next.close.length : limit;
    spans.push({ start: next.open, end, kind: next.kind });
    from = end;
  }
  return spans;
}

/**
 * Whether a span is the only non-whitespace content on its line. Such
 * statement/comment lines (e.g. `{% if %}` / `{% endif %}`) carry YAML
 * structure for the template engine only, so substitution blanks the whole
 * line instead of leaving a bogus scalar inside the mapping.
 * @param text The raw document text.
 * @param span The span to test.
 * @returns True when only whitespace surrounds the span on its line.
 */
function isAloneOnLine(text: string, span: TemplateSpan): boolean {
  const lineStart = text.lastIndexOf("\n", span.start - 1) + 1;
  const nextLine = text.indexOf("\n", span.end);
  const lineEnd = nextLine === -1 ? text.length : nextLine;
  return (
    text.slice(lineStart, span.start).trim() === "" &&
    text.slice(span.end, lineEnd).trim() === ""
  );
}

/** Result of substituting the template tokens in a document. */
export interface SubstitutedText {
  /**
   * Text with every template span replaced, of the SAME length as the
   * input, so all offsets in the substituted text are valid original
   * coordinates.
   */
  text: string;
  /** The replaced spans, in original coordinates. */
  spans: TemplateSpan[];
}

/**
 * Replace every Jinja token in the text with a same-length placeholder:
 * value interpolations become numeric placeholders, and statement/comment
 * lines that stand alone are blanked out entirely so the surrounding YAML
 * structure is what gets validated.
 * @param text The raw document text.
 * @returns The substituted text (same length) and the replaced spans.
 */
export function substituteJinja(text: string): SubstitutedText {
  const spans = findTemplateSpans(text);
  if (spans.length === 0) {
    return { text, spans };
  }
  const chars = [...text];
  for (const span of spans) {
    // Statement/comment lines that stand alone carry structure for the
    // template engine only: blank them so the real content around them is
    // validated. Everything else becomes the numeric placeholder "0...01",
    // which parses as the integer 1 and is equally valid inside strings.
    const blank =
      (span.kind === "statement" || span.kind === "comment") &&
      isAloneOnLine(text, span);
    chars.fill(blank ? " " : "0", span.start, span.end);
    if (!blank) {
      chars[span.end - 1] = "1";
    }
  }
  return { text: chars.join(""), spans };
}

/**
 * Whether an offset range overlaps any template span, i.e. whether a
 * diagnostic pointing at [start, end) should be dropped as templated
 * content.
 * @param spans The spans returned by substituteJinja().
 * @param start Inclusive start offset of the range to test.
 * @param end Exclusive end offset of the range to test.
 * @returns True when the range intersects a span.
 */
export function overlapsTemplateSpan(
  spans: TemplateSpan[],
  start: number,
  end: number,
): boolean {
  return spans.some((span) => start < span.end && end > span.start);
}

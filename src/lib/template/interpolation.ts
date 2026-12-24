/**
 * Compose `${VAR}` interpolation tolerance. `docker compose` substitutes
 * `${VAR}` (with its `-`/`:+`/`?` modifier forms) from the environment
 * before applying the schema, so a file with `replicas: "${COUNT}"` is
 * perfectly valid at runtime even though the literal text fails the
 * schema's integer type check.
 *
 * The treatment mirrors the Jinja machinery in
 * @src/lib/template/jinja: a length-preserving substitution replaces
 * every interpolation with a same-length numeric placeholder, so the
 * substituted text parses to a document with the original coordinates
 * and the returned spans let diagnostic filtering drop the errors that
 * point at interpolated content.
 *
 * Scope (subset): only the braced `${...}` form. Bare `$VAR` is left
 * alone (it appears too freely inside ordinary strings), and `$$` is
 * respected as compose's escape (a literal dollar, never interpolated),
 * so `$$COUNT` keeps failing a numeric type check exactly like compose
 * would keep it literal.
 */

import { SubstitutedText, TemplateSpan } from "@src/lib/template/jinja";

/**
 * Scan text for compose variable interpolations. Only the braced form
 * is recognized: `$$` is the compose escape and is skipped entirely,
 * a lone `$` is an ordinary character, and `${` with no `}` on its line
 * spans to the end of the line (the same recovery as unterminated Jinja
 * tokens, so half-typed variables produce no noisy schema errors while
 * editing). An empty `${}` is NOT a span: compose itself rejects it,
 * so the error should surface.
 * @param text The raw document text.
 * @returns The interpolation spans in document order, non-overlapping.
 */
export function findVarSpans(text: string): TemplateSpan[] {
  const spans: TemplateSpan[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "$") {
      i += 1;
      continue;
    }
    if (text[i + 1] === "$") {
      // compose escape: "$$" is a literal "$", never an interpolation.
      i += 2;
      continue;
    }
    if (text[i + 1] !== "{") {
      // Bare "$VAR" is left as-is (see module doc).
      i += 1;
      continue;
    }
    const lineEnd = text.indexOf("\n", i);
    const limit = lineEnd === -1 ? text.length : lineEnd;
    const close = text.indexOf("}", i + 2);
    if (close !== -1 && close < limit) {
      if (close > i + 2) {
        spans.push({ start: i, end: close + 1, kind: "interpolation" });
      }
      // Empty "${}": compose rejects it, so leave it visible.
      i = close + 1;
    } else {
      // Unterminated: recover to the end of the line.
      spans.push({ start: i, end: limit, kind: "interpolation" });
      i = limit;
    }
  }
  return spans;
}

/**
 * Replace every compose variable interpolation in the text with a
 * same-length numeric placeholder ("0...01", parsing as the integer 1
 * and equally valid inside strings), so type checks against the schema
 * see what compose would see after interpolation.
 * @param text The raw document text.
 * @returns The substituted text (same length) and the replaced spans.
 */
export function substituteVars(text: string): SubstitutedText {
  const spans = findVarSpans(text);
  if (spans.length === 0) {
    return { text, spans };
  }
  const chars = [...text];
  for (const span of spans) {
    chars.fill("0", span.start, span.end);
    chars[span.end - 1] = "1";
  }
  return { text: chars.join(""), spans };
}

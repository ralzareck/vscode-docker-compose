/**
 * Document-level template preparation, shared by the YAML doc cache and
 * the diagnostic provider so both always see the same substituted text.
 *
 * Compose variables (`${VAR}`) are substituted in every compose document —
 * docker compose interpolates them in plain files too. Jinja tokens are
 * substituted only in the dedicated jinja-docker-compose language mode,
 * where templating is the point of the file. Both passes are
 * length-preserving, so the result keeps the original coordinates and the
 * merged span list can filter diagnostics without offset remapping.
 */

import * as vscode from "vscode";

import { isJinjaComposeDocument } from "@src/lib/config";
import { substituteJinja, TemplateSpan } from "@src/lib/template/jinja";
import { substituteVars } from "@src/lib/template/interpolation";

/** Result of preparing a document for parsing. */
export interface PreparedText {
  /** Text with every recognized template span substituted, same length as the input. */
  text: string;
  /** The substituted spans, in original coordinates, ordered by start. */
  spans: TemplateSpan[];
}

/**
 * Substitute the templated parts of a compose document:
 * - jinja-docker-compose mode: Jinja tokens first, then compose `${VAR}`
 *   interpolation on the substituted text (spans never overlap, since the
 *   Jinja pass has already replaced any `${` it contained),
 * - every other compose mode: compose `${VAR}` interpolation only.
 * @param document The document (decides the language mode).
 * @param raw The raw document text.
 * @returns The substituted text and the merged span list.
 */
export function substituteDocumentTemplates(
  document: vscode.TextDocument,
  raw: string,
): PreparedText {
  if (isJinjaComposeDocument(document)) {
    const jinja = substituteJinja(raw);
    // Run the variable pass on the substituted text so a `${...}` inside a
    // Jinja token is not double-counted: the Jinja pass has already
    // replaced those characters.
    const vars = substituteVars(jinja.text);
    return {
      text: vars.text,
      spans: [...jinja.spans, ...vars.spans].sort((a, b) => a.start - b.start),
    };
  }
  return substituteVars(raw);
}

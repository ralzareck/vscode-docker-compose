/**
 * Per-document YAML AST cache shared by validation, hover and completion:
 * those fire on every cursor move, so each document keeps ONE parsed document
 * (keyed by URI, replaced when the document version changes, removed when the
 * document closes) instead of being re-parsed on every request.
 */
import * as vscode from "vscode";
import * as YAML from "yaml";

import { isTooLarge } from "@src/lib/config";

/** A cached YAML AST together with the document version it was parsed from. */
interface CachedDoc {
  version: number;
  doc: YAML.Document.Parsed | null;
}

/** Parsed YAML ASTs keyed by document URI (one entry per open document). */
const yamlDocCache = new Map<string, CachedDoc>();

/**
 * Drop the cached YAML AST for a document. Only needed when the document
 * closes: edits bump the version, which getYamlDoc() already detects.
 */
export function invalidateYamlDoc(document: vscode.TextDocument): void {
  yamlDocCache.delete(document.uri.toString());
}

/**
 * Parse (or fetch from cache) the YAML AST for a document. Hovers and
 * completions fire on every cursor move, so each document keeps ONE cache
 * entry (keyed by URI) that is replaced when the document version changes,
 * and removed when the document closes (invalidateYamlDoc), so the cache
 * holds at most one AST per open document. Very large files are not parsed
 * at all (same limit as validation).
 * @param document The document to parse.
 * @returns The parsed YAML document, or null on parse failure or oversized file.
 */
export function getYamlDoc(
  document: vscode.TextDocument,
): YAML.Document.Parsed | null {
  const key = document.uri.toString();
  const cached = yamlDocCache.get(key);
  if (cached && cached.version === document.version) {
    return cached.doc;
  }
  const text = document.getText();
  if (isTooLarge(text)) {
    yamlDocCache.delete(key);
    return null;
  }
  let yamlDoc: YAML.Document.Parsed | null;
  try {
    // merge: true keeps the AST consistent with validation (see
    // @src/features/diagnostic/diagnosticProvider).
    yamlDoc = YAML.parseDocument(text, { keepSourceTokens: true, merge: true });
  } catch {
    yamlDoc = null;
  }
  yamlDocCache.set(key, { version: document.version, doc: yamlDoc });
  return yamlDoc;
}

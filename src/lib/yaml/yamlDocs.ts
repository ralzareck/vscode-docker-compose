/**
 * Per-document YAML AST cache shared by validation, hover and completion:
 * those fire on every cursor move, so each document keeps ONE parsed document
 * (keyed by URI, replaced when the document version changes, removed when the
 * document closes) instead of being re-parsed on every request.
 *
 * One YamlDocCache instance is shared through YamlDocCache.getInstance().
 */
import * as vscode from "vscode";
import * as YAML from "yaml";

import { isTooLarge } from "@src/lib/config";
import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";
import { substituteDocumentTemplates } from "@src/lib/template/prepare";
import { TemplateSpan } from "@src/lib/template/jinja";

/** A cached YAML AST together with the document version it was parsed from. */
interface CachedDoc {
  version: number;
  doc: YAML.Document.Parsed | null;
  /** Template spans replaced before parsing, in document coordinates. */
  spans: TemplateSpan[];
}

export class YamlDocCache {
  private static _instance: YamlDocCache | undefined;

  /** Parsed YAML ASTs keyed by document URI (one entry per open document). */
  private readonly entries = new Map<string, CachedDoc>();

  public static getInstance(): YamlDocCache {
    if (!YamlDocCache._instance) {
      YamlDocCache._instance = new YamlDocCache();
    }
    return YamlDocCache._instance;
  }

  /**
   * Drop every cached AST. Not needed in normal operation (entries are
   * invalidated per document); useful for tests and memory pressure.
   */
  public clear(): void {
    this.entries.clear();
  }

  /**
   * Drop the cached YAML AST for a document. Only needed when the document
   * closes: edits bump the version, which get() already detects.
   * @param document The document whose AST should be dropped.
   */
  public invalidate(document: vscode.TextDocument): void {
    this.entries.delete(document.uri.toString());
  }

  /**
   * Parse (or fetch from cache) the YAML AST for a document. Hovers and
   * completions fire on every cursor move, so each document keeps ONE cache
   * entry (keyed by URI) that is replaced when the document version changes,
   * and removed when the document closes (invalidate()), so the cache holds
   * at most one AST per open document. Very large files are not parsed at
   * all (same limit as validation).
   * @param document The document to parse.
   * @returns The parsed YAML document, or null on parse failure or oversized file.
   */
  public get(document: vscode.TextDocument): YAML.Document.Parsed | null {
    const key = document.uri.toString();
    const cached = this.entries.get(key);
    if (cached && cached.version === document.version) {
      return cached.doc;
    }
    const raw = document.getText();
    if (isTooLarge(raw)) {
      this.entries.delete(key);
      return null;
    }
    // Every compose document goes through the length-preserving template
    // substitution: compose `${VAR}` interpolation in plain files (docker
    // compose interpolates them before applying the schema), Jinja tokens
    // additionally in the dedicated jinja-docker-compose mode. The parsed
    // document keeps the original coordinates and every consumer of the
    // cache (hover, completion, symbols, validation) works unchanged.
    const { text, spans } = substituteDocumentTemplates(document, raw);
    let yamlDoc: YAML.Document.Parsed | null;
    try {
      // merge: true keeps the AST consistent with validation (see
      // @src/features/diagnostic/diagnosticProvider).
      yamlDoc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
    } catch {
      yamlDoc = null;
    }
    this.entries.set(key, { version: document.version, doc: yamlDoc, spans });
    return yamlDoc;
  }

  /**
   * The template spans (in document coordinates) that were substituted away
   * before parsing, for diagnostics filtering. Ensures the document is
   * parsed first, so the spans are always in sync with get().
   * @param document The document to inspect.
   * @returns The replaced spans, empty when the document has none (or is
   * too large to parse).
   */
  public spansFor(document: vscode.TextDocument): TemplateSpan[] {
    // get() is idempotent and returns the cached AST when the version still
    // matches, so calling it unconditionally keeps doc and spans in sync.
    this.get(document);
    return this.entries.get(document.uri.toString())?.spans ?? [];
  }
}

const yamlDocCache = YamlDocCache.getInstance();

/**
 * Parse (or fetch from cache) the YAML AST for a document through the shared
 * cache. Kept as a free function because the cache is a pure lib utility the
 * providers call on every request.
 * @param document The document to parse.
 * @returns The parsed YAML document, or null on parse failure or oversized file.
 */
export function getYamlDoc(
  document: vscode.TextDocument,
): YAML.Document.Parsed | null {
  return yamlDocCache.get(document);
}

/**
 * Drop the shared cache's entry for a document (called on document close).
 * @param document The document that closed.
 */
export function invalidateYamlDoc(document: vscode.TextDocument): void {
  yamlDocCache.invalidate(document);
}

/**
 * The template spans (in document coordinates) that were substituted away
 * before the shared cache parsed the document. Used by validation to drop
 * diagnostics that point at templated content.
 * @param document The document to inspect.
 * @returns The replaced spans, empty when the document has none (or is too
 * large to parse).
 */
export function getTemplateSpans(
  document: vscode.TextDocument,
): TemplateSpan[] {
  return yamlDocCache.spansFor(document);
}

/**
 * VS Code hover provider: shows documentation for Compose keys and values.
 *
 * Owns the per-document YAML AST cache (hovers fire on every cursor move,
 * so parsed documents are reused) and delegates the pure schema-walking to
 * ./tools/hover. The active schema comes from ./schema.
 */
import * as vscode from 'vscode';
import * as YAML from 'yaml';
import { pathAtOffset, lookupSchemaPath, buildHoverText } from './tools/hover';
import { getSchema } from './schema';
import { MAX_FILE_BYTES } from './tools/constants';

/** A cached YAML AST together with the document version it was parsed from. */
interface CachedDoc {
  version: number;
  doc: any;
}

/** Parsed YAML ASTs keyed by document URI (one entry per open document). */
const yamlDocCache = new Map<string, CachedDoc>();

/**
 * Document selector for the hover provider: dedicated-language files plus
 * plain-yaml files whose names match the compose patterns (same .yaml-only
 * recognition as the validator).
 */
export function hoverSelector(): vscode.DocumentSelector {
  return [
    { language: 'docker-compose' },
    { language: 'yaml', pattern: '**/compose*.yaml' },
    { language: 'yaml', pattern: '**/compose*.yaml.j2' },
    { language: 'yaml', pattern: '**/docker-compose*.yaml' },
    { language: 'yaml', pattern: '**/docker-compose*.yaml.j2' }
  ];
}

/** Drop the cached YAML AST for a document (called when the document changes or closes). */
export function invalidateYamlDoc(document: vscode.TextDocument): void {
  yamlDocCache.delete(document.uri.toString());
}

/**
 * Hover provider: resolve the key path under the cursor, look it up in the
 * schema, and render path + description + type + allowed values as Markdown.
 */
export function provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | null {
  const schema = getSchema();
  if (!schema) {
    return null;
  }
  const yamlDoc = getYamlDoc(document);
  if (!yamlDoc) {
    return null;
  }
  const segments = pathAtOffset(yamlDoc, document.offsetAt(position));
  if (!segments || segments.length === 0) {
    return null;
  }
  const text = buildHoverText(lookupSchemaPath(schema, segments), segments, schema);
  if (!text) {
    return null;
  }
  const markdown = new vscode.MarkdownString(text);
  markdown.isTrusted = false;
  return new vscode.Hover(markdown);
}

/**
 * Parse (or fetch from cache) the YAML AST for a document. Hovers and
 * completions fire on every cursor move, so each document keeps ONE cache
 * entry (keyed by URI) that is replaced when the document version changes 
 * invalidation on change/close is therefore instant and the cache can never
 * accumulate stale versions of the same file. Very large files are not
 * parsed at all (same limit as validation).
 * @param document The document to parse.
 * @returns The parsed YAML document, or null on parse failure or oversized file.
 */
export function getYamlDoc(document: vscode.TextDocument): any {
  const key = document.uri.toString();
  const cached = yamlDocCache.get(key);
  if (cached && cached.version === document.version) {
    return cached.doc;
  }
  if (Buffer.byteLength(document.getText(), 'utf8') > MAX_FILE_BYTES) {
    yamlDocCache.delete(key);
    return null;
  }
  let yamlDoc: any = null;
  try {
    // merge: true keeps the AST consistent with validation (see validation.ts).
    yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true, merge: true });
  } catch (error) {
    yamlDoc = null;
  }
  if (yamlDocCache.size > 50) {
    yamlDocCache.clear();
  }
  yamlDocCache.set(key, { version: document.version, doc: yamlDoc });
  return yamlDoc;
}

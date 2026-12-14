/**
 * VS Code hover provider: shows documentation for Compose keys and values.
 *
 * Owns the per-document YAML AST cache (hovers fire on every cursor move,
 * so parsed documents are reused) and delegates the pure logic to ./lib:
 * cursor path resolution (./lib/yamlPath), schema lookup (./lib/schemaLookup)
 * and Markdown rendering (./lib/hover). The active schema comes from ./schema.
 */
import * as vscode from 'vscode';
import * as YAML from 'yaml';
import { pathAtOffset } from '@src/lib/yamlPath';
import { lookupSchemaPath } from '@src/lib/schemaLookup';
import { buildHoverText } from '@src/lib/hover';
import { getSchema } from '@src/schema';
import { COMPOSE_FILE_GLOBS, COMPOSE_YML_GLOBS, DEFAULT_SCHEMA_URL, isTooLarge } from './lib/constants';
import { getConfig } from '@src/lib/config';
import { isComposeDocument } from '@src/validation';

/** A cached YAML AST together with the document version it was parsed from. */
interface CachedDoc {
  version: number;
  doc: YAML.Document.Parsed | null;
}

/** Parsed YAML ASTs keyed by document URI (one entry per open document). */
const yamlDocCache = new Map<string, CachedDoc>();

/**
 * Document selector for the hover and completion providers: dedicated-language
 * files plus plain-yaml files whose names match the compose patterns (see
 * COMPOSE_FILE_GLOBS). The `.yml` globs are always listed because a selector
 * is fixed at activation, while the `includeYml` setting can change at any
 * time: the providers re-check isComposeDocument() on every request.
 */
export function composeSelector(): vscode.DocumentSelector {
  return [
    { language: 'docker-compose' },
    ...[...COMPOSE_FILE_GLOBS, ...COMPOSE_YML_GLOBS].map(pattern => ({ language: 'yaml', pattern }))
  ];
}

/**
 * Drop the cached YAML AST for a document. Only needed when the document
 * closes: edits bump the version, which getYamlDoc() already detects.
 */
export function invalidateYamlDoc(document: vscode.TextDocument): void {
  yamlDocCache.delete(document.uri.toString());
}

/**
 * Hover provider: resolve the key path under the cursor, look it up in the
 * schema, and render path + description + type + allowed values as Markdown.
 */
export function provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | null {
  const schema = getSchema();
  if (!schema || !isComposeDocument(document)) {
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
  const sourceUrl = getConfig('schemaUrl', DEFAULT_SCHEMA_URL);
  const text = buildHoverText(lookupSchemaPath(schema, segments), segments, schema, sourceUrl);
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
 * entry (keyed by URI) that is replaced when the document version changes,
 * and removed when the document closes (invalidateYamlDoc), so the cache
 * holds at most one AST per open document. Very large files are not parsed
 * at all (same limit as validation).
 * @param document The document to parse.
 * @returns The parsed YAML document, or null on parse failure or oversized file.
 */
export function getYamlDoc(document: vscode.TextDocument): YAML.Document.Parsed | null {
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
  let yamlDoc: YAML.Document.Parsed | null = null;
  try {
    // merge: true keeps the AST consistent with validation (see validation.ts).
    yamlDoc = YAML.parseDocument(text, { keepSourceTokens: true, merge: true });
  } catch {
    yamlDoc = null;
  }
  yamlDocCache.set(key, { version: document.version, doc: yamlDoc });
  return yamlDoc;
}

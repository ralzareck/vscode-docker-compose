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

/** Parsed YAML ASTs keyed by "uri#version" so hovers avoid re-parsing. */
const yamlDocCache = new Map<string, any>();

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
  yamlDocCache.delete(documentCacheKey(document));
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
  const text = buildHoverText(lookupSchemaPath(schema, segments), segments);
  if (!text) {
    return null;
  }
  const markdown = new vscode.MarkdownString(text);
  markdown.isTrusted = false;
  return new vscode.Hover(markdown);
}

/** 
 * Cache key identifying a specific version of a document. 
 * @param document The document to identify.
 * @returns The cache key.
 */
function documentCacheKey(document: vscode.TextDocument): string {
  return `${document.uri.toString()}#${document.version}`;
}

/**
 * Parse (or fetch from cache) the YAML AST for a document. Hovers fire on
 * every cursor move, so the cache keyed by "uri#version" avoids re-parsing
 * the same text repeatedly; the cache is reset once it grows past 50 entries.
 * @param document The document to parse.
 * @returns The parsed YAML document, or null on parse failure.
 */
export function getYamlDoc(document: vscode.TextDocument): any {
  const key = documentCacheKey(document);
  if (yamlDocCache.has(key)) {
    return yamlDocCache.get(key);
  }
  let yamlDoc: any = null;
  try {
    yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true });
  } catch (error) {
    yamlDoc = null;
  }
  if (yamlDocCache.size > 50) {
    yamlDocCache.clear();
  }
  yamlDocCache.set(key, yamlDoc);
  return yamlDoc;
}

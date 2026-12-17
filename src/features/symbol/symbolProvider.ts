/**
 * VS Code document symbol provider: feeds the Outline view, the breadcrumb
 * bar and "Go to Symbol in Editor" (Ctrl+Shift+O) with the structure of the
 * compose file.
 *
 * The outline is purely AST-based — it needs no schema, so it keeps working
 * even when no schema could be loaded. Every mapping key becomes a symbol
 * (services, then each service, then each service attribute, ...); sequence
 * items are deliberately not emitted, since enumerating every `- "8080:80"`
 * port entry would be noise. Reuses the per-document YAML AST cache from
 * ./hoverProvider, so no extra parsing happens.
 */
import * as vscode from 'vscode';
import { YAMLMap } from 'yaml';
import type { ParsedNode } from 'yaml';

import { rangeOfOffsets, rangeOf } from '@src/features/symbol/symbolUtils';
import { MAX_SYMBOL_DEPTH } from '@src/features/symbol/symbolConstants';

import { getYamlDoc } from '@src/lib/yaml/yamlDocs';
import { keyValue } from '@src/lib/yaml/yamlPath';
import { isComposeDocument } from '@src/lib/config';

/** Stack guard for pathological nesting (the AST itself is acyclic). */
const MAX_SYMBOL_DEPTH = 64;

/**
 * Document symbol provider: build the outline of a compose document. Like the
 * hover and completion providers, isComposeDocument() is re-checked on every
 * request: the document selector is fixed at activation, while the opt-in
 * `.yml` support (dockerComposeSyntax.includeYml) can change at any time.
 * @param document The document to describe.
 * @returns The document symbols, empty when the document is not a compose
 *   file or cannot be parsed.
 */
export function provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
  if (!isComposeDocument(document)) {
    return [];
  }
  const yamlDoc = getYamlDoc(document);
  if (!yamlDoc || !yamlDoc.contents) {
    return [];
  }
  return symbolsOf(document, yamlDoc.contents, 0);
}

/**
 * Recursively turn a YAML AST node into document symbols: mapping keys become
 * symbols (Object for a mapping value, Property otherwise) whose children are
 * the symbols of their value. Ranges come from the AST's source offsets: the
 * selection range is the KEY (what VS Code highlights when the symbol is
 * clicked), the full range spans key and value (what outline folding uses).
 * @param document The document the offsets refer to.
 * @param node The AST node to walk.
 * @param depth Current nesting depth (stack guard).
 * @returns The symbols of this node.
 */
function symbolsOf(document: vscode.TextDocument, node: ParsedNode | null | undefined, depth: number): vscode.DocumentSymbol[] {
  if (!(node instanceof YAMLMap) || depth > MAX_SYMBOL_DEPTH) {
    return [];
  }
  const symbols: vscode.DocumentSymbol[] = [];
  for (const pair of node.items) {
    const name = keyValue(pair.key);
    if (name === null) {
      continue;
    }
    const kind = pair.value instanceof YAMLMap ? vscode.SymbolKind.Object : vscode.SymbolKind.Property;
    const keyRange = rangeOf(document, pair.key);
    // The full range spans key and value; an empty value (`key:`) contributes
    // nothing, so the key's own range is used.
    const keyOffsets = pair.key?.range ?? [0, 0];
    const valueOffsets = pair.value?.range ?? keyOffsets;
    const symbol = new vscode.DocumentSymbol(
      name,
      '',
      kind,
      rangeOfOffsets(document, Math.min(keyOffsets[0], valueOffsets[0]), Math.max(keyOffsets[1], valueOffsets[1])),
      keyRange
    );
    symbol.children = symbolsOf(document, pair.value, depth + 1);
    symbols.push(symbol);
  }
  return symbols;
}

/**
 * Convert source offsets into a VS Code range. The `yaml` package emits
 * UTF-16 offsets, which is exactly what positionAt expects.
 * @param document The document the offsets refer to.
 * @param start The starting offset.
 * @param end The ending offset.
 * @returns The range.
 */
function rangeOfOffsets(document: vscode.TextDocument, start: number, end: number): vscode.Range {
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

/**
 * Range of a YAML AST node (its `range` is `[start, end, ...]`).
 * @param document The document the offsets refer to.
 * @param node The AST node.
 * @returns The range of the node.
 */
function rangeOf(document: vscode.TextDocument, node: ParsedNode | null | undefined): vscode.Range {
  return rangeOfOffsets(document, node?.range?.[0] ?? 0, node?.range?.[1] ?? 0);
}

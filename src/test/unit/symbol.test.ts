/**
 * Tests for the document symbol provider (src/symbolProvider.ts).
 *
 * The vscode API is replaced with vi.mock('vscode'): Vitest hoists the mock
 * above every import, which replaces both the Module._load hook and the
 * late-require dance from the plain-Node suites.
 */
import { describe, test, expect, vi } from 'vitest';

import { provideDocumentSymbols } from '@src/symbolProvider';
import { SAMPLE_SYMBOL } from '@src/test/samples';
import { fakeDoc, fileUri, ensure } from '@src/test/stub';
import { DocumentSymbol } from 'vscode';

// A fake vscode API exposing just what symbolProvider (and its transitive
// imports: hoverProvider -> schema -> logging) touch.
vi.mock('vscode', () => {
  class DocumentSymbol {
    name: string; detail: string; kind: number; range: Range; selectionRange: Range; children: DocumentSymbol[];
    constructor(name: string, detail: string, kind: number, range: Range, selectionRange: Range) {
      this.name = name; this.detail = detail; this.kind = kind;
      this.range = range; this.selectionRange = selectionRange; this.children = [];
    }
  }
  class Range {
    start: Position; end: Position;
    constructor(start: Position, end: Position) {
      this.start = start; this.end = end;
    }
  }
  class Position {
    readonly line: number; readonly character: number;
    constructor(line: number, character: number) {
      this.line = line; this.character = character;
    }
  }
  return {
    SymbolKind: { Object: 18, Property: 6 },
    DocumentSymbol,
    Range,
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
  };
});

const composeDoc = () => fakeDoc(SAMPLE_SYMBOL, { uri: fileUri('/sample.yaml'), fileName: '/sample.yaml' });

describe('Test symbol provider', () => {
  const symbols: DocumentSymbol[] = provideDocumentSymbols(composeDoc());
  const findSymbol = (name: string, sym: DocumentSymbol[] = symbols) => ensure(sym.find((s: DocumentSymbol) => s.name === name));
  const lineOf = (needle: string) => SAMPLE_SYMBOL.split('\n').findIndex(l => l.includes(needle));

  test('top-level keys become symbols, in document order', () => {
    expect(symbols.map((s) => s.name)).toEqual(['name', 'services', 'volumes', 'x-custom']);
  });

  test('service names are children of services, in document order', () => {
    expect(findSymbol('services').children.map((s: DocumentSymbol) => s.name)).toEqual(['web', 'db']);
  });

  test('a mapping value is a SymbolKind.Object, a scalar value a SymbolKind.Property', () => {
    expect(findSymbol('services').kind).toBe(18);
    expect(findSymbol('web', findSymbol('services').children).kind).toBe(18);
    expect(findSymbol('name').kind).toBe(6);
  });

  test('service attributes are grandchildren, sequence items are NOT emitted', () => {
    const web: DocumentSymbol = findSymbol('web', findSymbol('services').children);
    expect(web.children.map((s: DocumentSymbol) => s.name)).toEqual(['image', 'ports', 'logging']);
  });

  test('selection range points at the key, full range spans the value', () => {
    const image: DocumentSymbol = findSymbol('image', findSymbol('web', findSymbol('services').children).children);
    expect(image.selectionRange.start.line).toBe(lineOf('image: nginx'));
    expect(image.range.end.line).toBe(lineOf('image: nginx'));
  });

  test('a mapping symbol spans its whole value block (down to the last service)', () => {
    const services: DocumentSymbol = findSymbol('services');
    expect(services.range.start.line).toBe(lineOf('services:'));
    expect(services.range.end.line).toBeGreaterThanOrEqual(lineOf('image: postgres'));
    expect(services.range.end.line).toBeLessThan(lineOf('volumes:'));
  });

  test('an empty value (`logging:`) still yields a symbol', () => {
    const logging: DocumentSymbol = findSymbol('logging', findSymbol('web', findSymbol('services').children).children);
    expect(logging).toBeDefined();
    expect(logging.kind).toBe(6);
  });

  test('a non-compose document -> no symbols', () => {
    const unrelated = provideDocumentSymbols(
      fakeDoc(SAMPLE_SYMBOL, { uri: fileUri('/data.json'), languageId: 'json', fileName: '/data.json' }));
    expect(unrelated).toEqual([]);
  });

  test('parse-error document -> no crash, returns an array', () => {
    const broken = provideDocumentSymbols(
      fakeDoc('::: not yaml [', { uri: fileUri('/broken.yaml'), fileName: '/broken.yaml' }));
    expect(Array.isArray(broken)).toBe(true);
  });

  test('empty document -> no symbols (no AST contents)', () => {
    const blank = provideDocumentSymbols(
      fakeDoc('', { uri: fileUri('/empty.yaml'), fileName: '/empty.yaml' }));
    expect(blank).toEqual([]);
  });

  test('second call served from the shared AST cache (same result)', () => {
    const again = provideDocumentSymbols(composeDoc());
    expect(again.length).toBe(symbols.length);
    expect(again[0].name).toBe(symbols[0].name);
  });
});

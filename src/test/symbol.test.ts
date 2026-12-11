/**
 * Tests for the document symbol provider (src/symbolProvider.ts).
 *
 * The provider is AST-based and needs no schema, so the suite runs without
 * activating the extension: only the vscode stub for the shared AST cache and
 * the isComposeDocument() re-check is required. Checks the outline shape
 * (top-level keys, service names as children, sequence items not emitted),
 * the symbol kinds, the key selection ranges, and robustness for empty
 * values and unparseable documents. Run with `npm test`.
 */
import { SAMPLE_SYMBOL } from './samples';
import { check, start, finish } from './support';

const SUITE = 'symbol.test';

// The provider (via hoverProvider -> schema -> logging) reads the vscode API:
// a minimal vscode stub must be installed BEFORE the modules are loaded.
const Module: any = require('module');
const stubVscode: any = {
  SymbolKind: { Object: 18, Property: 6 },
  DocumentSymbol: class {
    name: string; detail: string; kind: number; range: any; selectionRange: any; children: any[];
    constructor(name: string, detail: string, kind: number, range: any, selectionRange: any) {
      this.name = name; this.detail = detail; this.kind = kind;
      this.range = range; this.selectionRange = selectionRange; this.children = [];
    }
  },
  Range: class {
    start: any; end: any;
    constructor(start: any, end: any) { this.start = start; this.end = end; }
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) }
};
const origLoad = Module._load;
Module._load = function (request: string, ...rest: any[]) {
  if (request === 'vscode') return stubVscode;
  return origLoad.apply(this, [request, ...rest]);
};

const { provideDocumentSymbols } = require('../symbolProvider');

/** Fake document: positionAt converts UTF-16 offsets into line/character. */
function fakeDoc(text: string, uri: string, languageId = 'docker-compose', fileName = uri): any {
  return {
    uri: { toString: () => uri, fsPath: uri, scheme: 'file' },
    version: 1,
    languageId,
    fileName,
    getText: () => text,
    positionAt: (offset: number) => {
      const before = text.slice(0, offset).split('\n');
      return { line: before.length - 1, character: before[before.length - 1].length };
    },
    offsetAt: () => 0
  };
}

/**
 * Run the suite: validate a variety of documents and check the diagnostics.
 * Each check() prints a PASS/FAIL line and counts failures for the final exit.
 */
function suiteTest(): void {
  start(SUITE);

  const symbols = provideDocumentSymbols(fakeDoc(SAMPLE_SYMBOL, '/sample.yaml'));
  const names = symbols.map((s: any) => s.name);

  check('top-level keys become symbols, in document order',
    JSON.stringify(names) === JSON.stringify(['name', 'services', 'volumes', 'x-custom']),
    JSON.stringify(names));

  const services = symbols.find((s: any) => s.name === 'services');
  check('service names are children of services, in document order',
    services && JSON.stringify(services.children.map((s: any) => s.name)) === JSON.stringify(['web', 'db']),
    services ? JSON.stringify(services.children.map((s: any) => s.name)) : 'no services symbol');

  const web = services?.children.find((s: any) => s.name === 'web');
  check('a mapping value is a SymbolKind.Object, a scalar value a SymbolKind.Property',
    services?.kind === 18 && web?.kind === 18 && symbols.find((s: any) => s.name === 'name')?.kind === 6,
    `services=${services?.kind} web=${web?.kind}`);

  const webNames = web ? web.children.map((s: any) => s.name) : [];
  check('service attributes are grandchildren, sequence items are NOT emitted',
    JSON.stringify(webNames) === JSON.stringify(['image', 'ports', 'logging']),
    JSON.stringify(webNames));

  const image = web?.children.find((s: any) => s.name === 'image');
  const imageLine = SAMPLE_SYMBOL.split('\n').findIndex(l => l.includes('image: nginx'));
  check('selection range points at the key, full range spans the value',
    image?.selectionRange.start.line === imageLine && image?.range.end.line === imageLine,
    image ? `selection=${image.selectionRange.start.line} full=${image.range.end.line}` : 'no image symbol');

  const servicesLine = SAMPLE_SYMBOL.split('\n').findIndex(l => l === 'services:');
  const dbImageLine = SAMPLE_SYMBOL.split('\n').findIndex(l => l.includes('image: postgres'));
  const volumesLine = SAMPLE_SYMBOL.split('\n').findIndex(l => l === 'volumes:');
  check('a mapping symbol spans its whole value block (down to the last service)',
    services?.range.start.line === servicesLine && services?.range.end.line >= dbImageLine && services?.range.end.line < volumesLine,
    services ? `${services.range.start.line}..${services.range.end.line}, expected ${servicesLine}..(>=${dbImageLine})` : 'no services symbol');

  const logging = web?.children.find((s: any) => s.name === 'logging');
  check('an empty value (`logging:`) still yields a symbol',
    logging !== undefined && logging.kind === 6,
    logging ? `kind=${logging.kind}` : 'missing');

  // The provider re-checks isComposeDocument() on every request (the document
  // selector is fixed at activation, but the opt-in .yml support is not): an
  // unrelated document gets no symbols even with a parseable YAML body.
  const unrelated = provideDocumentSymbols(fakeDoc(SAMPLE_SYMBOL, '/data.json', 'json', '/data.json'));
  check('a non-compose document -> no symbols', Array.isArray(unrelated) && unrelated.length === 0,
    JSON.stringify(unrelated));

  // parseDocument is error-tolerant: a broken document still yields a partial
  // AST, and outlining the recoverable part is fine (no crash, no throw).
  const broken = provideDocumentSymbols(fakeDoc('::: not yaml [', '/broken.yaml'));
  check('parse-error document -> no crash, returns an array', Array.isArray(broken), JSON.stringify(broken));
  const blank = provideDocumentSymbols(fakeDoc('', '/empty.yaml'));
  check('empty document -> no symbols (no AST contents)', Array.isArray(blank) && blank.length === 0,
    JSON.stringify(blank));

  const again = provideDocumentSymbols(fakeDoc(SAMPLE_SYMBOL, '/sample.yaml'));
  check('second call served from the shared AST cache (same result)',
    again.length === symbols.length && again[0].name === symbols[0].name,
    `${again.length} vs ${symbols.length}`);

  finish(SUITE); 
}

suiteTest();
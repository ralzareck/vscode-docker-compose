/**
 * Tests for the completion provider in src/completionProvider.ts.
 *
 * Like the other suites, the `vscode` API is stubbed via a Module._load hook
 * installed BEFORE the extension modules are loaded. The real bundled schema
 * is loaded through schema.loadValidator() so that $ref resolution, enum
 * values and "Options include:" descriptions are exercised end to end.
 * Run with `npm test`.
 */
import * as path from 'path';
import { check, start, finish } from './support';

const SUITE = 'completion.test';

// src/completionProvider pulls in ./logging and ./hover, which read the
// vscode configuration: a vscode stub must be installed BEFORE loading.
const Module: any = require('module');
const origLoad = Module._load;
Module._load = function (request: string, ...rest: any[]) {
  if (request === 'vscode') {
    return {
      CompletionItem: function (this: any, label: string, kind?: number) {
        this.label = label;
        this.kind = kind;
      },
      CompletionItemKind: { Property: 9, Keyword: 13, EnumMember: 19, Value: 11 },
      MarkdownString: function (this: any, value: string) { this.value = value; },
      Position: function (this: any, line: number, character: number) {
        this.line = line;
        this.character = character;
      },
      workspace: { getConfiguration: () => ({ get: () => 'INFO' }) }
    };
  }
  return origLoad.apply(this, [request, ...rest]);
};

const { loadValidator, getSchema } = require('../schema');
const { provideCompletionItems } = require('../completionProvider');

const repo = path.join(__dirname, '..', '..');

// Load the REAL bundled schema (same path resolution as in the extension:
// context.asAbsolutePath('schemas/compose-spec.json')).
loadValidator({
  globalState: { get: () => undefined, update: async () => {} },
  asAbsolutePath: (relative: string) => path.join(repo, relative)
} as any);

/**
 * Minimal TextDocument stand-in: the completion provider only uses getText(),
 * offsetAt() and (transitively) the URI-keyed YAML AST cache. `version` can be
 * overridden to simulate editing the same document (same URI) repeatedly.
 */
let nextFakeId = 0;

class FakeDocument {
  constructor(text: string, version = 1) {
    this._text = text;
    // Monotonic identity so each FakeDocument gets its own entry in the
    // provider's URI-keyed YAML AST cache (they must not share it).
    const id = nextFakeId++;
    this.uri = { toString: () => `file:///fake/compose-${id}.yaml` };
    this.version = version;
  }
  _text: string;
  uri: { toString: () => string };
  version: number;
  languageId = 'docker-compose';
  fileName = '/fake/compose.yaml';

  getText(): string {
    return this._text;
  }

  /**
   * Offset of a (line, character) position, computed by scanning lines.
   * @param position The position to convert.
   * @returns The zero-based offset into the document text.
   */
  offsetAt(position: { line: number; character: number }): number {
    const lines = this._text.split('\n');
    let offset = 0;
    for (let i = 0; i < position.line && i < lines.length; i++) {
      offset += lines[i].length + 1;
    }
    const line = lines[Math.min(position.line, lines.length - 1)] ?? '';
    return Math.min(offset + Math.max(position.character, 0), this._text.length);
  }
}

/** Shorthand: cursor at end of the last line. */
function atEnd(text: string): any {
  const doc = new FakeDocument(text);
  const lines = text.split('\n');
  const line = lines.length - 1;
  const character = (lines[line] ?? '').length;
  return provideCompletionItems(doc, { line, character } as any) ?? null;
}

/** Shorthand: cursor at a specific line/character. */
function at(text: string, line: number, character: number): any {
  return provideCompletionItems(new FakeDocument(text), { line, character } as any) ?? null;
}

/** Labels of a suggestion list. */
function labels(items: any[] | null): string[] {
  return items ? items.map((item: any) => item.label) : [];
}

/**
 * Run the suite: validate a variety of documents and check the diagnostics.
 * Each check() prints a PASS/FAIL line and counts failures for the final exit.
 */
function suiteTest(): void {
  start(SUITE);

  check('real bundled schema loaded for the suite', (() => {
    // loadValidator() above must have produced a working schema: every other
    // check in this suite depends on it.
    return getSchema() !== null && typeof getSchema().$id === 'string';
  })());

  const rootDoc = 'serv';
  check('partial root key => top-level keys suggested', (() => {
    const items = atEnd(rootDoc);
    const l = labels(items);
    return l.includes('services') && l.includes('networks') && l.includes('volumes');
  })());

  check('root key suggestions include the x- pattern key', (() => {
    const l = labels(atEnd(rootDoc));
    return l.includes('x-');
  })());

  check('root key suggestions carry descriptions', (() => {
    const items = atEnd(rootDoc) ?? [];
    const services = items.find((item: any) => item.label === 'services');
    return Boolean(services && typeof services.documentation === 'string' && services.documentation.length > 0);
  })());

  check('accepting a key suggestion inserts the colon', (() => {
    const items = atEnd(rootDoc) ?? [];
    const services = items.find((item: any) => item.label === 'services');
    return Boolean(services && services.insertText === 'services: ');
  })());

  const nestedDoc = 'services:\n  web:\n    im';
  check('partial nested key => service attributes suggested', (() => {
    const l = labels(atEnd(nestedDoc));
    return l.includes('image') && l.includes('build') && l.includes('restart');
  })());

  check('service attribute suggestions include x- pattern key', (() => {
    const l = labels(atEnd(nestedDoc));
    return l.includes('x-');
  })());

  check('service attribute detail shows types', (() => {
    const items = atEnd(nestedDoc) ?? [];
    const image = items.find((item: any) => item.label === 'image');
    return Boolean(image && typeof image.detail === 'string' && image.detail.length > 0);
  })());

  // Empty line inside a service block: pathAtOffset finds no node (the offset
  // is outside every parsed node), so the provider falls back to root keys.
  const blankInsideDoc = 'services:\n  web:\n    image: nginx\n\n    ';
  check('cursor on blank line does not crash and suggests something', (() => {
    const items = atEnd(blankInsideDoc);
    return Array.isArray(items) && items.length > 0;
  })());

  // Inserting a key BETWEEN other keys: the partial word merges with the
  // following lines into one bogus AST key ("re ports"), which previously
  // broke the schema lookup and suppressed all suggestions. Cursor on the
  // partial-key line (line 3, after "re").
  const betweenDoc = 'services:\n  web:\n    image: nginx\n    re\n    ports:\n      - "8080:80"';
  check('partial key typed between other keys => service attributes suggested', (() => {
    const l = labels(at(betweenDoc, 3, 6));
    return l.includes('image') && l.includes('restart') && l.includes('depends_on');
  })());

  const blankBetweenDoc = 'services:\n  web:\n    image: nginx\n\n    ports:\n      - "8080:80"';
  check('blank line between other keys => service attributes suggested', (() => {
    const l = labels(at(blankBetweenDoc, 3, 0));
    return l.includes('image') && l.includes('restart') && l.includes('depends_on');
  })());

  const valuePartialDoc = 'services:\n  web:\n    restart: al';
  check('restart value => enum-style values suggested', (() => {
    const l = labels(atEnd(valuePartialDoc));
    return l.includes('always') && l.includes('no') && l.includes('on-failure') && l.includes('unless-stopped');
  })());

  const conditionDoc = 'services:\n  web:\n    depends_on:\n      db:\n        condition: ';
  check('condition value => service states suggested', (() => {
    const l = labels(atEnd(conditionDoc));
    return l.includes('service_started') && l.includes('service_healthy') && l.includes('service_completed_successfully');
  })());

  const booleanDoc = 'services:\n  web:\n    tty: ';
  check('boolean value => true/false suggested', (() => {
    const l = labels(atEnd(booleanDoc));
    return l.includes('true') && l.includes('false');
  })());

  const stdinOpenDoc = 'services:\n  web:\n    stdin_open: ';
  check('boolean|string key suggests literals AND true/false', (() => {
    const l = labels(atEnd(stdinOpenDoc));
    return l.includes('true') && l.includes('false');
  })());

  check('cursor at column 0 of a complete key line still resolves', (() => {
    const text = 'services:\n  web:\n    image: x';
    const items = at(text, 0, 0);
    return Array.isArray(items) && items.length > 0;
  })());

  check('comment line => no completions', (() => {
    return atEnd('# note: this is a comment') === null;
  })());

  check('no schema fallback: value position on unknown key => null', (() => {
    return atEnd('services:\n  web:\n    totally_unknown_key: ') === null;
  })());

  // The YAML AST cache is keyed by URI only (with the version stored alongside
  // the doc): the SAME document with a bumped version must be re-parsed, not
  // served from a stale cache entry.
  check('same URI with bumped version => cache re-parses new content', (() => {
    const v1Text = 'services:\n  web:\n    restart: al';
    const doc = new FakeDocument(v1Text);
    const lines1 = v1Text.split('\n');
    const before = labels(provideCompletionItems(doc, { line: lines1.length - 1, character: (lines1[lines1.length - 1] ?? '').length } as any));
    const v2Text = 'services:\n  web:\n    tty: ';
    doc._text = v2Text;
    doc.version = 2;
    const lines2 = v2Text.split('\n');
    const after = labels(provideCompletionItems(doc, { line: lines2.length - 1, character: (lines2[lines2.length - 1] ?? '').length } as any));
    return before.includes('always') && after.includes('true') && after.includes('false');
  })());

  finish(SUITE);

}

suiteTest();
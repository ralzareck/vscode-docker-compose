/**
 * Tests for the hover logic in src/hover.ts (pure functions, with a minimal
 * vscode stub for the logging configuration).
 *
 * Parses a sample compose file into a YAML AST, "hovers" at the offsets of
 * specific keys and values, and checks the resolved schema path and the
 * rendered Markdown (description, type, allowed values). Run with `npm test`.
 */
import * as path from 'path';
import * as fs from 'fs';
import * as YAML from 'yaml';
import { check, start, finish } from './support';

const SUITE = 'hover.test';

// src/hover.ts pulls in ./logging, which reads the vscode configuration: a
// minimal vscode stub must be installed BEFORE the hover module is loaded.
const Module: any = require('module');
const origLoad = Module._load;
Module._load = function (request: string, ...rest: any[]) {
  if (request === 'vscode') {
    return { workspace: { getConfiguration: () => ({ get: () => 'INFO' }) } };
  }
  return origLoad.apply(this, [request, ...rest]);
};
const { pathAtOffset, lookupSchemaPath, buildHoverText, getNodeTypes, getNodeAllowedValues } = require('../tools/hover');

const repo = path.join(__dirname, '..', '..');
// The real bundled schema is used, so $defs/$ref/oneOf resolution is tested.
const schema = JSON.parse(fs.readFileSync(path.join(repo, 'schemas/compose-spec.json'), 'utf8'));

const sample = `name: my-stack
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      target: dev
    depends_on:
      db:
        condition: service_healthy
    ports:
      - "8080:80"
    restart: always
x-custom: {}
networks:
  frontend:
    driver: bridge
`;

/** 
 * Offset of the nth (1-based) occurrence of `needle` in `text`. 
 * @param text The document text.
 * @param needle The string to hover over.
 * @param occurrence The 1-based occurrence of the needle to hover over.
 * @returns The offset of the occurrence, or -1 if not found.
 */
function offsetOf(text: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, index + 1);
  }
  return index;
}

/** 
 * Simulate a hover just inside the token: return path segments + hover text. 
 * @param text The document text.
 * @param needle The string to hover over.
 * @param occurrence The 1-based occurrence of the needle to hover over.
 * @returns The path segments and hover text, or null if not found.
 */
function hoverAt(text: string, needle: string, occurrence = 1): { segments: Array<string | number> | null; text: string | null } {
  const doc = YAML.parseDocument(text, { keepSourceTokens: true });
  const segments = pathAtOffset(doc, offsetOf(text, needle, occurrence) + 1);
  const node = segments ? lookupSchemaPath(schema, segments) : null;
  // The provider passes the schema root as third argument so getNodeTypes can
  // resolve $ref branches; mirror that here.
  return { segments, text: buildHoverText(node, segments || [], schema) };
}

/**
 * Run the suite: validate a variety of documents and check the diagnostics.
 * Each check() prints a PASS/FAIL line and counts failures for the final exit.
 */
function suiteTest(): void {
  start(SUITE);

  // Top-level key resolves to the schema's root `services` property.
  const top = hoverAt(sample, 'services:');
  check('hover on services -> path', top.segments!.join('.') === 'services', top.segments && top.segments.join('.'));
  check('hover on services -> description', !!top.text && /services/i.test(top.text), top.text);

  // Nested key resolves through the full document path.
  const image = hoverAt(sample, 'image:');
  check('hover on image -> path', image.segments!.join('.') === 'services.web.image', image.segments && image.segments.join('.'));
  check('hover on image -> description', !!image.text && image.text.length > 10, image.text);

  // Deeper nesting (services.web.build.context).
  const context = hoverAt(sample, 'context:');
  check('hover on build.context -> path', context.segments!.join('.') === 'services.web.build.context', context.segments && context.segments.join('.'));
  check('hover on build.context -> description', !!context.text && context.text.length > 10);

  // Enum value: path resolves to the condition property and the hover lists
  // the allowed values (oneOf/const in the schema).
  const condition = hoverAt(sample, 'service_healthy');
  check('hover on enum value -> path includes condition', condition.segments!.join('.') === 'services.web.depends_on.db.condition', condition.segments && condition.segments.join('.'));
  check('hover on enum value -> shows allowed values', !!condition.text && /Allowed values/.test(condition.text) && condition.text.includes('service_healthy'));

  // List items contribute a numeric segment to the path.
  const seqItem = hoverAt(sample, '"8080:80"');
  check('hover on ports list item -> path includes index', Array.isArray(seqItem.segments) && seqItem.segments.includes(0), seqItem.segments && seqItem.segments.join('.'));
  check('hover on ports list item -> text', !!seqItem.text);

  // x- extension keys resolve via the additionalProperties fallback.
  const xKey = hoverAt(sample, 'x-custom');
  check('hover on x- extension key -> resolves', !!xKey.text, xKey.text && xKey.text.slice(0, 60));

  const driver = hoverAt(sample, 'bridge');
  check('hover on driver value -> description or enum', !!driver.text);

  const bogus = hoverAt(sample, 'name: my-stack');
  check('hover on top-level scalar -> text', !!bogus.text);

  // Offset 0 (before any content) still yields a usable (empty) path.
  const outside = (() => {
    const doc = YAML.parseDocument(sample, { keepSourceTokens: true });
    return pathAtOffset(doc, 0);
  })();
  check('path at doc start -> non-null', Array.isArray(outside));

  // Regression: an all-numeric path (hovering a sequence item itself) used to
  // render the title as the literal string "undefined" because the `if
  // (displayPath)` guard was always true for arrays.
  const listItemHover = buildHoverText({ type: 'string' }, [0], schema);
  check('all-numeric path -> no `undefined` title', !!listItemHover && !listItemHover.includes('undefined'), listItemHover);
  check('all-numeric path -> still shows the type', !!listItemHover && /\*Type\*.*`string`/.test(listItemHover), listItemHover);

  // getNodeTypes must return a FLAT array: nested `type: [a, b]` branches used
  // to produce [[...]], breaking the callers' .includes() checks.
  check('getNodeTypes flattens nested type arrays', JSON.stringify(getNodeTypes({ oneOf: [{ type: ['boolean', 'string'] }] }, schema)) === '["boolean","string"]', getNodeTypes({ oneOf: [{ type: ['boolean', 'string'] }] }, schema));

  // oneOf branches that are $refs must be resolved through the schema root.
  const refRoot = { $defs: { b: { type: 'boolean' }, s: { type: 'string' } } };
  check('getNodeTypes resolves oneOf $ref branches via root', JSON.stringify(getNodeTypes({ oneOf: [{ $ref: '#/$defs/b' }, { $ref: '#/$defs/s' }] }, refRoot)) === '["boolean","string"]', getNodeTypes({ oneOf: [{ $ref: '#/$defs/b' }, { $ref: '#/$defs/s' }] }, refRoot));
  check('getNodeTypes ignores unresolvable $ref branches', getNodeTypes({ oneOf: [{ $ref: '#/$defs/missing' }] }, refRoot).length === 0);

  // Multi-line "Options include" descriptions: the `s` flag lets the pattern
  // span line breaks (single-line descriptions were matched before).
  const multilineValues = getNodeAllowedValues({ description: 'The restart policy.\n Options include: \'no\', \'always\', \'on-failure\'.' });
  check('multi-line Options-include description -> allowed values', multilineValues.includes('no') && multilineValues.includes('always') && multilineValues.includes('on-failure'), JSON.stringify(multilineValues));

  finish(SUITE);
}

suiteTest();
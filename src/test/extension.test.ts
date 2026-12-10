/**
 * Tests for src/extension.ts (schema validation + document recognition).
 *
 * extension.ts requires the `vscode` API, which only exists inside a VS Code
 * host. Instead of launching one, this suite hooks Module._load and serves a
 * minimal stub for any `require('vscode')`, letting the real extension code
 * run under plain Node (against the compiled dist/extension.js). Run with
 * `npm test`.
 */
import * as path from 'path';
import { check, start, finish } from './support';

const SUITE = 'extension.test';

// Required with require() (not import) so that Module._load stays writable:
// an `import * as` namespace copy would be read-only under esModuleInterop.
const Module: any = require('module');

const repo = path.join(__dirname, '..', '..');

// Minimal stand-ins for the vscode geometry classes used by the extension.
class Position {
  constructor(line: number, character: number) { this.line = line; this.character = character; }
  line: number; character: number;
}
class Range {
  constructor(a: Position, b: Position) { this.start = a; this.end = b; }
  start: Position; end: Position;
}
class Diagnostic {
  // severity is optional, as in the real vscode API.
  constructor(range: Range, message: string, severity?: number) { this.range = range; this.message = message; this.severity = severity; }
  range: Range; message: string; severity?: number;
}

// Diagnostics recorded by the stubbed collection, keyed by uri.fsPath: lets
// the suite observe what validateDocument() actually reported.
const storedDiagnostics = new Map<string, Diagnostic[]>();

// Warning messages shown to the user (schema fallback test).
const warnings: string[] = [];

// Values served by the stubbed workspace.getConfiguration() (tests override them).
const settings: Record<string, unknown> = {};

// Listeners registered with workspace.onDidChangeConfiguration().
const configListeners: Array<(event: any) => void> = [];

// Lines written to the output channel (activation / logging tests).
const logLines: string[] = [];

// Stub of the subset of the vscode API the extension touches.
const stubVscode: any = {
  Position, Range, Diagnostic,
  Hover: function (this: any, contents: any) { this.contents = contents; },
  MarkdownString: function (this: any, value: string) { this.value = value; },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  DiagnosticTag: { Unnecessary: 1, Deprecated: 2 },
  languages: {
    createDiagnosticCollection: () => ({
      set: (uri: any, diags: Diagnostic[]) => storedDiagnostics.set(uri && uri.fsPath, diags),
      delete: (uri: any) => storedDiagnostics.delete(uri && uri.fsPath)
    }),
    registerHoverProvider: () => ({ dispose() {} }),
    registerCompletionItemProvider: () => ({ dispose() {} }),
    registerDocumentSymbolProvider: () => ({ dispose() {} })
  },
  workspace: {
    onDidOpenTextDocument: () => ({ dispose() {} }),
    onDidChangeTextDocument: () => ({ dispose() {} }),
    onDidCloseTextDocument: () => ({ dispose() {} }),
    onDidChangeConfiguration: (listener: (event: any) => void) => { configListeners.push(listener); return { dispose() {} }; },
    textDocuments: [] as any[],
    getConfiguration: () => ({ get: (key: string) => settings[key] })
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  window: {
    showErrorMessage: async () => {},
    showWarningMessage: async (message: string) => { warnings.push(message); },
    showInformationMessage: async () => {},
    createOutputChannel: () => ({ appendLine(line: string) { logLines.push(line); }, show() {}, dispose() {} })
  }
};

// Redirect every `require('vscode')` (including transitive ones) to the stub.
const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: any[]) {
  if (request === 'vscode') return stubVscode;
  return origLoad.apply(this, [request, ...rest]);
};

// Loaded with require() (not import) so the Module._load hook above is in
// place before vscode is first requested.
const ext: any = require(path.join(repo, 'dist', 'extension.js'));

// Activation context good enough for loadValidator() to pick the bundled schema.
const context = {
  subscriptions: [] as any[],
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} }
};
ext.activate(context);
// What activation alone logged (later tests log errors on purpose).
const activationLog = logLines.slice();

const validSample = `name: my-stack
x-common: &default
  restart: unless-stopped
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      dockerfile: Dockerfile
      target: dev
    ports:
      - "8080:80"
    environment:
      DEBUG: true
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost"]
      interval: 30s
    volumes:
      - ./site:/usr/share/nginx/html:ro
    networks:
      - frontend
    deploy:
      replicas: 3
      resources:
        limits:
          memory: 512M
  db:
    image: postgres:16
    restart: always
    networks:
      frontend:
        aliases:
          - database
networks:
  frontend:
    driver: bridge
volumes:
  data:
    external: true
`;

// Test documents derived from the valid sample, each violating one rule.
const badType = validSample.replace('      replicas: 3', '      replicas: true');
const badTopKey = 'servicesz:\n  web:\n    image: nginx\n';
const badUnknownProp = 'services:\n  web:\n    image: nginx\n    imag: bad\n';
const invalidYaml = 'services:\n  web:\n   - broken\n  [oops';

/**
 * Fake Uri with the two fields the extension reads.
 * @param fsPath The file system path.
 * @param scheme The URI scheme (default `file`).
 * @returns A fake Uri.
 */
function fileUri(fsPath: string, scheme = 'file'): any {
  return { fsPath, scheme };
}

/**
 * Build a fake TextDocument exposing just what the extension uses, including
 * a real offset -> line/character conversion (positionAt) so diagnostics can
 * be checked against exact lines.
 * @param text The document text.
 * @param overrides Optional properties to override the defaults.
 * @returns A fake TextDocument.
 */
function fakeDoc(text: string, overrides: any = {}): any {
  const lines = text.split('\n');
  const lineStarts: number[] = [];
  let pos = 0;
  for (const line of lines) { lineStarts.push(pos); pos += line.length + 1; }
  return Object.assign({
    languageId: 'docker-compose',
    fileName: '/proj/compose.yaml',
    uri: fileUri('/proj/compose.yaml'),
    getText: () => text,
    positionAt(offset: number) {
      let lo = 0, hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1;
      }
      return new Position(lo, offset - lineStarts[lo]);
    }
  }, overrides);
}

/**
 * Run the suite: validate a variety of documents and check the diagnostics.
 * Each check() prints a PASS/FAIL line and counts failures for the final exit.
 */
async function suiteTest(): Promise<void> {
  start(SUITE);

  // A fully valid file must produce no diagnostics at all.
  const okDiags = ext.validateText(fakeDoc(validSample));
  check('valid file -> 0 diagnostics', okDiags.length === 0, JSON.stringify(okDiags.map((d: Diagnostic) => d.message), null, 2));

  // Type violation: replicas must be an integer, not a boolean.
  const typeDiags = ext.validateText(fakeDoc(badType));
  check('bad type -> 1 diagnostic', typeDiags.length === 1, JSON.stringify(typeDiags.map((d: Diagnostic) => d.message), null, 2));
  check('bad type -> message mentions type', typeDiags.length === 1 && /integer|string/i.test(typeDiags[0].message), typeDiags.length && typeDiags[0].message);
  const typeLine = badType.split('\n').findIndex(l => l.includes('replicas: true'));
  check('bad type -> points at the replicas value line', typeDiags.length === 1 && typeDiags[0].range.start.line === typeLine,
    `expected ${typeLine + 1}, got ${typeDiags.length && typeDiags[0].range.start.line + 1}`);

  // Unknown top-level key: nothing in the schema matches "servicesz".
  const topDiags = ext.validateText(fakeDoc(badTopKey));
  check('unknown top-level key -> 1 diagnostic', topDiags.length >= 1, JSON.stringify(topDiags.map((d: Diagnostic) => d.message), null, 2));
  check('unknown top-level key -> line 1', topDiags.length >= 1 && topDiags[0].range.start.line === 0,
    `got line ${topDiags.length && topDiags[0].range.start.line + 1}`);

  // Unknown property inside a service: the diagnostic must underline the key.
  const propDiags = ext.validateText(fakeDoc(badUnknownProp));
  check('unknown service key -> 1 diagnostic', propDiags.length >= 1, JSON.stringify(propDiags.map((d: Diagnostic) => d.message), null, 2));
  check('unknown service key -> line 4', propDiags.length >= 1 && propDiags[0].range.start.line === 3,
    `got line ${propDiags.length && propDiags[0].range.start.line + 1}`);

  // --- Regression tests from the full review ------------------------------
  const messages = (diags: Diagnostic[]): string => JSON.stringify(diags.map(d => d.message));

  // One anchor referenced by many services must not blow the `yaml`
  // package's default alias budget (100): that used to throw out of
  // validateText and leave the previous diagnostics on screen.
  const manyAliases = 'x-log: &log\n  driver: json-file\nservices:\n'
    + Array.from({ length: 150 }, (_, i) => `  s${i}:\n    image: nginx\n    logging: *log\n`).join('');
  let aliasDiags: Diagnostic[] | null = null;
  let aliasError: unknown = null;
  try { aliasDiags = ext.validateText(fakeDoc(manyAliases)); } catch (error) { aliasError = error; }
  check('150 references to one anchor -> no exception, 0 diagnostics', aliasDiags !== null && aliasDiags.length === 0, aliasError ?? (aliasDiags && messages(aliasDiags)));

  // Past the (large) budget the problem is reported, not thrown.
  const aliasBomb = 'x-a: &a v\nservices:\n  w:\n    image: nginx\n    labels:\n'
    + Array.from({ length: 11000 }, (_, i) => `      k${i}: *a`).join('\n') + '\n';
  const bombDiags = ext.validateText(fakeDoc(aliasBomb));
  check('alias budget exceeded -> one explicit diagnostic', bombDiags.length === 1 && /Cannot validate/.test(bombDiags[0].message), messages(bombDiags));

  // validateDocument() must survive an unexpected failure and clear stale diagnostics.
  // A YAML syntax error makes validateText() call positionAt(), which fails here.
  const throwingDoc = fakeDoc(invalidYaml, { positionAt: () => { throw new Error('boom'); } });
  storedDiagnostics.set('/proj/compose.yaml', [new Diagnostic(new Range(new Position(0, 0), new Position(0, 1)), 'stale')]);
  let escaped: unknown = null;
  try { ext.validateDocument(throwingDoc); } catch (error) { escaped = error; }
  check('validateDocument: unexpected failure does not escape', escaped === null, escaped);
  check('validateDocument: unexpected failure clears stale diagnostics', !storedDiagnostics.has('/proj/compose.yaml'));

  // Compose's merge tags: valid, and meaningless for schema validation.
  const tagged = `services:
  web:
    image: nginx
    ports: !override
      - "80:80"
    environment: !reset null
    volumes:
      - !reset "./a:/a"
      - ./b:/b
`;
  const taggedDiags = ext.validateText(fakeDoc(tagged));
  check('!override / !reset -> 0 diagnostics', taggedDiags.length === 0, messages(taggedDiags));
  const overrideBad = ext.validateText(fakeDoc('services:\n  web:\n    image: nginx\n    ports: !override 12\n'));
  check('!override does not hide a real error', overrideBad.length === 1 && overrideBad[0].range.start.line === 3, messages(overrideBad));

  // Empty / comment-only files are not errors.
  check('empty file -> 0 diagnostics', ext.validateText(fakeDoc('')).length === 0);
  check('comment-only file -> 0 diagnostics', ext.validateText(fakeDoc('# nothing here yet\n')).length === 0);

  // oneOf noise: a bad depends_on condition is ONE diagnostic, naming the allowed values.
  const badCondition = 'services:\n  web:\n    image: nginx\n    depends_on:\n      db:\n        condition: service_ready\n  db:\n    image: postgres\n';
  const conditionDiags = ext.validateText(fakeDoc(badCondition));
  check('bad depends_on condition -> exactly 1 diagnostic', conditionDiags.length === 1, messages(conditionDiags));
  check('bad depends_on condition -> allowed values listed, on the value line',
    conditionDiags.length === 1 && /service_healthy/.test(conditionDiags[0].message) && conditionDiags[0].range.start.line === 5, messages(conditionDiags));
  // A value of the wrong shape for EVERY branch keeps its type errors.
  const badPorts = ext.validateText(fakeDoc('services:\n  web:\n    image: nginx\n    ports: 12\n'));
  check('ports: 12 -> a type diagnostic is kept', badPorts.length >= 1 && badPorts.every((d: Diagnostic) => /must be/.test(d.message)), messages(badPorts));

  // Logging: a user who never downloaded a schema must not get warnings.
  check('activation with no cached schema -> no WARN/ERROR in the log', !activationLog.some(l => /\[(WARN|ERROR)\]/.test(l)), activationLog.join('\n'));
  check('activation logs which schema is used', activationLog.some(l => /Using the bundled schema/.test(l)));

  // Obsolete top-level `version:`: a Warning on the key, valid file otherwise.
  const withVersion = 'version: "3.9"\n' + validSample;
  const versionDiags = ext.validateText(fakeDoc(withVersion));
  check('version: -> exactly 1 diagnostic, a Warning', versionDiags.length === 1 && versionDiags[0].severity === 1, messages(versionDiags));
  check('version: -> on line 1, flagged deprecated',
    versionDiags.length === 1 && versionDiags[0].range.start.line === 0 && versionDiags[0].range.end.character === 'version'.length
      && versionDiags[0].tags?.[0] === 2, JSON.stringify(versionDiags.map((d: any) => [d.range, d.tags])));
  check('version: -> message says obsolete', versionDiags.length === 1 && /obsolete/.test(versionDiags[0].message));
  const versionAndError = ext.validateText(fakeDoc('version: "3"\n' + badUnknownProp));
  check('version: + real error -> warning first, error kept', versionAndError.length === 2 && versionAndError[0].severity === 1 && versionAndError[1].severity === 0, messages(versionAndError));
  settings.warnObsoleteVersion = false;
  check('warnObsoleteVersion=false -> no diagnostic', ext.validateText(fakeDoc(withVersion)).length === 0);
  delete settings.warnObsoleteVersion;
  check('nested "version" keys are not flagged',
    ext.validateText(fakeDoc('services:\n  web:\n    image: nginx\n    labels:\n      version: "1"\n')).length === 0);

  // `.yml` files are opt-in (dockerComposeSyntax.includeYml, off by default).
  const ymlDoc = (text: string, extra: any = {}) => fakeDoc(text, Object.assign({
    languageId: 'yaml', fileName: '/proj/docker-compose.yml', uri: fileUri('/proj/docker-compose.yml')
  }, extra));
  check('.yml: not a compose file by default', ext.isComposeDocument(ymlDoc(validSample)) === null);
  settings.includeYml = true;
  check('.yml: compose file with includeYml', ext.isComposeDocument(ymlDoc(validSample)) !== null);
  check('.yml: compose.prod.yml and docker-compose-dev.yml match',
    ['/p/compose.prod.yml', '/p/docker-compose-dev.yml', '/p/compose.yml'].every(f => ext.isComposeDocument(ymlDoc(validSample, { fileName: f })) !== null));
  check('.yml: composer.yml and other.yml still rejected',
    ['/p/composer.yml', '/p/other.yml', '/p/composes.yml'].every(f => ext.isComposeDocument(ymlDoc(validSample, { fileName: f })) === null));
  ext.validateDocument(ymlDoc(badUnknownProp));
  check('.yml: validated with includeYml', (storedDiagnostics.get('/proj/docker-compose.yml') ?? []).length >= 1);

  // Toggling the setting revalidates open documents and clears the others.
  const openYml = ymlDoc(badUnknownProp);
  stubVscode.workspace.textDocuments.push(openYml);
  storedDiagnostics.delete('/proj/docker-compose.yml');
  const configChange = (key: string) => configListeners.forEach(l => l({ affectsConfiguration: (k: string) => k === key }));
  configChange('dockerComposeSyntax.includeYml');
  check('includeYml on -> open .yml document validated', (storedDiagnostics.get('/proj/docker-compose.yml') ?? []).length >= 1);
  settings.includeYml = false;
  configChange('dockerComposeSyntax.includeYml');
  check('includeYml off -> its diagnostics cleared', !storedDiagnostics.has('/proj/docker-compose.yml'));
  stubVscode.workspace.textDocuments.length = 0;

  // The providers re-check on every request, since their selector is static.
  const hoverProvider = require(path.join(repo, 'dist', 'hoverProvider.js'));
  const hoverText = 'services:\n  web:\n    image: nginx\n';
  const hoverDoc = (extra: any) => ymlDoc(hoverText, Object.assign({ version: 1, offsetAt: () => hoverText.indexOf('image') + 1 }, extra));
  const hoverAt = new Position(2, 5);
  check('hover on a .yml file: nothing without includeYml', hoverProvider.provideHover(hoverDoc({}), hoverAt) === null);
  settings.includeYml = true;
  check('hover on a .yml file: works with includeYml', hoverProvider.provideHover(hoverDoc({ uri: { fsPath: '/proj/docker-compose.yml', scheme: 'file', toString: () => 'file:///proj/docker-compose.yml' } }), hoverAt) !== null);
  const selector = hoverProvider.composeSelector();
  check('selector lists the .yml globs (language yaml)', selector.some((e: any) => e.language === 'yaml' && e.pattern === '**/docker-compose.yml'));
  delete settings.includeYml;

  // Broken YAML: syntax errors are reported (as "Invalid YAML") and stop
  // schema validation until fixed.
  const yamlDiags = ext.validateText(fakeDoc(invalidYaml));
  check('invalid YAML -> at least 1 diagnostic', yamlDiags.length >= 1, JSON.stringify(yamlDiags.map((d: Diagnostic) => d.message), null, 2));
  check('invalid YAML -> messages say Invalid YAML', yamlDiags.length >= 1 && yamlDiags.every((d: Diagnostic) => /Invalid YAML/.test(d.message)));

  // YAML merge keys (<<: *anchor) are common in Compose files and must be
  // resolved, not surfaced as an ordinary "<<" key that fails the schema.
  const mergeSample = `x-default: &default
  restart: unless-stopped
services:
  web:
    <<: *default
    image: nginx
`;
  const mergeDiags = ext.validateText(fakeDoc(mergeSample));
  check('merge keys -> 0 diagnostics', mergeDiags.length === 0, JSON.stringify(mergeDiags.map((d: Diagnostic) => d.message), null, 2));

  // One broken property inside a service must not cascade into bogus
  // "unevaluated properties" errors for its siblings (ajv drops the property
  // evaluations of the failed allOf branch; see filterAjvErrors). An empty
  // `logging:` value — a YAML null where the schema wants an object — is the
  // real-world trigger. The diagnostic must also underline the `logging` KEY
  // on its own line, not the document start (the null value is a zero-width
  // AST node whose range would otherwise collapse to 1:1).
  const cascadeSample = `services:
  web:
    image: nginx
    hostname: web
    volumes:
      - /data
    environment:
      TZ: UTC
    labels:
      stack: utility
    logging:
`;
  const cascadeDiags = ext.validateText(fakeDoc(cascadeSample));
  const loggingLine = cascadeSample.split('\n').findIndex(l => l.trim() === 'logging:');
  check('empty logging value -> single error, no unevaluated cascade',
    cascadeDiags.length === 1 && !/unevaluated/.test(cascadeDiags[0].message) && /object/.test(cascadeDiags[0].message),
    JSON.stringify(cascadeDiags.map((d: Diagnostic) => d.message)));
  check('empty logging value -> squiggle on the logging key',
    cascadeDiags.length === 1 && cascadeDiags[0].range.start.line === loggingLine && cascadeDiags[0].range.start.character === 4,
    `expected line ${loggingLine + 1} col 5, got ${cascadeDiags.length ? `${cascadeDiags[0].range.start.line + 1}:${cascadeDiags[0].range.start.character + 1}` : 'none'}`);

  // ajv messages carry the useful parameters: the offending property name.
  check('unknown service key -> message names the property',
    propDiags.length >= 1 && propDiags[0].message.includes("'imag'"), propDiags.length && propDiags[0].message);

  // Multibyte content: the `yaml` package reports offsets in UTF-16 code
  // units, matching document.positionAt. The three emoji on the image line
  // shift every following offset by 3 UTF-16 units (3 code points less), so
  // a code-point-based implementation would point the tab-error squiggle at
  // the wrong line.
  const emojiYamlError = 'services:\n  web:\n    image: "😀😀😀"\n\tbad: x\n';
  const emojiDiags = ext.validateText(fakeDoc(emojiYamlError));
  check('multibyte -> yaml syntax error found', emojiDiags.length >= 1, JSON.stringify(emojiDiags.map((d: Diagnostic) => d.message), null, 2));
  check('multibyte -> error positioned on the tab line (utf-16 offsets)',
    emojiDiags.length >= 1 && emojiDiags[0].range.start.line === 3 && emojiDiags[0].range.start.character === 0,
    emojiDiags.length >= 1 ? `got line ${emojiDiags[0].range.start.line + 1}, char ${emojiDiags[0].range.start.character}` : 'no diagnostics');

  // The 2 MB skip guard measures real UTF-8 bytes: this document is under
  // 2,000,000 UTF-16 code units but its emoji push it over 2,000,000 bytes,
  // so validateDocument must skip it (no diagnostics set) even though the
  // YAML is invalid (unknown top-level key). Diagnostics reported before the
  // file grew must be dropped.
  storedDiagnostics.clear();
  const bigText = 'servicesz:\n  web:\n    image: ' + '😀'.repeat(700000) + '\n';
  storedDiagnostics.set('/proj/big.yaml', [new Diagnostic(new Range(new Position(0, 0), new Position(0, 1)), 'stale')]);
  ext.validateDocument(fakeDoc(bigText, { uri: fileUri('/proj/big.yaml'), fileName: '/proj/big.yaml' }));
  check('oversize in bytes -> validation skipped (nothing reported)',
    !storedDiagnostics.has('/proj/big.yaml'),
    `utf-16 length ${bigText.length}, utf-8 bytes ${Buffer.byteLength(bigText, 'utf8')}`);

  // Sanity check of the same path with a small document: diagnostics ARE set.
  ext.validateDocument(fakeDoc(badTopKey, { uri: fileUri('/proj/small.yaml'), fileName: '/proj/small.yaml' }));
  check('small document -> diagnostics still reported',
    (storedDiagnostics.get('/proj/small.yaml') || []).length >= 1);

  // Read-only views of compose files are not validated: their diagnostics
  // would duplicate the ones on the underlying file.
  ext.validateDocument(fakeDoc(badTopKey, { uri: fileUri('/proj/compose.yaml', 'git'), fileName: '/proj/compose.yaml' }));
  check('git diff view (scheme git) -> not validated', !storedDiagnostics.has('/proj/compose.yaml'));
  storedDiagnostics.clear();
  ext.validateDocument(fakeDoc(badTopKey, { uri: fileUri('/proj/compose.yaml'), fileName: '/proj/compose.yaml' }));
  check('scheme file -> validated', (storedDiagnostics.get('/proj/compose.yaml') || []).length >= 1);

  // Jinja templates (.j2) are highlighted but not valid YAML: never
  // validated, and stale diagnostics are dropped.
  storedDiagnostics.clear();
  storedDiagnostics.set('/proj/compose.prod.yaml.j2', [new Diagnostic(new Range(new Position(0, 0), new Position(0, 1)), 'stale')]);
  ext.validateDocument(fakeDoc(badTopKey, { uri: fileUri('/proj/compose.prod.yaml.j2'), fileName: '/proj/compose.prod.yaml.j2' }));
  check('.j2 template -> not validated, stale diagnostics dropped', !storedDiagnostics.has('/proj/compose.prod.yaml.j2'));

  // A cached schema that no longer compiles is discarded (with a warning)
  // and the bundled schema is used instead.
  const schemaModule = require(path.join(repo, 'dist', 'schema.js'));
  let cachedSchema: string | undefined = JSON.stringify({ type: 'object', properties: { a: { type: 'no-such-type' } } });
  schemaModule.loadValidator({
    asAbsolutePath: (p: string) => path.join(repo, p),
    globalState: { get: () => cachedSchema, update: async (_key: string, value: string | undefined) => { cachedSchema = value; } }
  });
  check('broken cached schema -> bundled schema used', schemaModule.getValidator() !== null && schemaModule.getSchema()?.properties?.services !== undefined);
  check('broken cached schema -> removed from globalState', cachedSchema === undefined);
  check('broken cached schema -> user warned once', warnings.length === 1, warnings.join('\n'));

  // Document recognition: language id OR compose file name (.yaml only).
  check('isComposeDocument: docker-compose language id', ext.isComposeDocument(fakeDoc(validSample)) !== null);
  check('isComposeDocument: yaml language but compose file name',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/docker-compose.override.yaml' })) !== null);
  check('isComposeDocument: yaml language, .j2 template file name',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/compose.prod.yaml.j2' })) !== null);
  check('isComposeDocument: .yml files are not matched (yaml-only recognition)',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/docker-compose.yml' })) === null);
  check('isComposeDocument: yaml language, compose.dev.yaml file name',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: 'compose.dev.yaml' })) !== null);
  check('isComposeDocument: composer.yaml is not a compose file',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/composer.yaml' })) === null);

  // The globs are duplicated in package.json (which cannot import TS): they
  // must stay in sync with COMPOSE_FILE_GLOBS, and every glob must describe
  // names that COMPOSE_FILENAME_PATTERN accepts.
  const manifest = require(path.join(repo, 'package.json'));
  const { COMPOSE_FILE_GLOBS, COMPOSE_FILENAME_PATTERN } = require(path.join(repo, 'dist', 'tools', 'constants.js'));
  const filenamePatterns: string[] = manifest.contributes.languages[0].filenamePatterns;
  check('package.json filenamePatterns == COMPOSE_FILE_GLOBS',
    JSON.stringify([...filenamePatterns].sort()) === JSON.stringify([...COMPOSE_FILE_GLOBS].sort()), filenamePatterns.join(', '));
  check('package.json yamlValidation globs == COMPOSE_FILE_GLOBS without .j2 (templates are not validated)',
    JSON.stringify([...manifest.contributes.yamlValidation[0].fileMatch].sort())
      === JSON.stringify(COMPOSE_FILE_GLOBS.filter((g: string) => !g.endsWith('.j2')).sort()));
  check('every glob, instantiated, matches COMPOSE_FILENAME_PATTERN',
    COMPOSE_FILE_GLOBS.every((g: string) => COMPOSE_FILENAME_PATTERN.test(g.replace('**/', '').replace('*', 'prod'))));

  check('isComposeDocument: unrelated yaml file rejected',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/pipeline.yml' })) === null);
  check('isComposeDocument: unrelated language and file name rejected',
    ext.isComposeDocument(fakeDoc(validSample, { languageId: 'json', fileName: '/a/b/data.json' })) === null);

  // --- Schema download (fetchJson) against a local HTTP server. -------------
  // Covers the paths of the "Update Compose Schema" command that the stubbed
  // vscode API cannot reach: success, redirects, definitive HTTP errors,
  // unparseable responses (the "Parse Error" class seen behind proxies/VPN)
  // and non-JSON bodies.
  const fetchJson = schemaModule.fetchJson as (url: string, token?: unknown) => Promise<Record<string, unknown>>;
  const http = require('http');
  const requests: string[] = [];
  const server = http.createServer((req: any, res: any) => {
    requests.push(req.url);
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/schema.json' });
      res.end();
    } else if (req.url === '/missing') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    } else if (req.url === '/garbage') {
      // Raw invalid HTTP on the socket: not even a status line.
      res.socket.write('this is not HTTP\r\n\r\n');
      res.socket.end();
    } else if (req.url === '/notjson') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>not json</html>');
    } else if (req.url === '/bad-redirect') {
      res.writeHead(302, { location: 'http://[::1:broken' });
      res.end();
    } else if (req.url === '/remote-redirect') {
      // End-to-end policy check: an https origin is not needed to exercise the
      // redirect branch — a plain-HTTP (loopback, therefore allowed) origin
      // redirecting to a REMOTE http URL must be refused with the same
      // "use https" policy error. The https -> http downgrade case itself
      // needs a TLS test server, so it stays covered at the urlPolicyError()
      // unit level below.
      res.writeHead(302, { location: 'http://example.com/schema.json' });
      res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"$id":"https://example.test/schema.json"}');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const okFetched = await fetchJson(`${base}/schema.json`);
  check('fetchJson: parses a JSON body', okFetched.$id === 'https://example.test/schema.json', JSON.stringify(okFetched));

  const redirected = await fetchJson(`${base}/redirect`);
  check('fetchJson: follows redirects', redirected.$id === 'https://example.test/schema.json');

  const notFound: any = await fetchJson(`${base}/missing`).then(() => null, (e: any) => e);
  check('fetchJson: HTTP 404 -> definitive error, no retry',
    notFound?.message === 'HTTP 404' && requests.filter((u: string) => u === '/missing').length === 1, notFound?.message);

  const garbage: any = await fetchJson(`${base}/garbage`).then(() => null, (e: any) => e);
  const garbageAttempts = requests.filter((u: string) => u === '/garbage').length;
  check('fetchJson: unparseable response -> Parse Error, retried once then fails',
    /^Parse Error/.test(String(garbage?.message)) && garbageAttempts === 2, `${garbage?.message} after ${garbageAttempts} attempt(s)`);

  const notJson: any = await fetchJson(`${base}/notjson`).then(() => null, (e: any) => e);
  check('fetchJson: non-JSON body -> SyntaxError (definitive, no retry)',
    notJson instanceof SyntaxError && requests.filter((u: string) => u === '/notjson').length === 1, String(notJson?.message));

  const badRedirect: any = await fetchJson(`${base}/bad-redirect`).then(() => null, (e: any) => e);
  check('fetchJson: malformed redirect Location -> explicit error (not a Parse Error)',
    /invalid URL/.test(String(badRedirect?.message)), String(badRedirect?.message));

  const remoteRedirect: any = await fetchJson(`${base}/remote-redirect`).then(() => null, (e: any) => e);
  const remoteRedirectAttempts = requests.filter((u: string) => u === '/remote-redirect').length;
  check('fetchJson: redirect to a remote http URL refused (no retry, target never contacted)',
    /use https/.test(String(remoteRedirect?.message)) && remoteRedirectAttempts === 1,
    `${remoteRedirect?.message} after ${remoteRedirectAttempts} request(s)`);

  await new Promise<void>(resolve => server.close(() => resolve()));

  // --- Download URL policy: the schema is compiled as trusted code, so it
  // must not travel in clear (except from the local machine) and a redirect
  // may never leave https.
  const urlPolicyError = schemaModule.urlPolicyError as (target: URL, from?: URL) => string | null;
  check('urlPolicy: https allowed', urlPolicyError(new URL('https://raw.githubusercontent.com/x.json')) === null);
  check('urlPolicy: http to localhost / 127.0.0.1 / [::1] allowed',
    ['http://localhost:8080/x.json', 'http://127.0.0.1/x.json', 'http://[::1]:9000/x.json'].every(u => urlPolicyError(new URL(u)) === null));
  check('urlPolicy: http to a remote host refused', /use https/.test(String(urlPolicyError(new URL('http://example.com/x.json')))));
  check('urlPolicy: other protocols refused', urlPolicyError(new URL('ftp://example.com/x.json')) !== null);
  check('urlPolicy: https -> http redirect refused, even to localhost',
    /refusing redirect from https/.test(String(urlPolicyError(new URL('http://localhost/x.json'), new URL('https://example.com/x.json')))));
  check('urlPolicy: http (local) -> https redirect allowed',
    urlPolicyError(new URL('https://example.com/x.json'), new URL('http://localhost/x.json')) === null);

  const remoteHttp: any = await fetchJson('http://example.com/schema.json').then(() => null, (e: any) => e);
  check('fetchJson: remote http URL refused before any request (no retry)', /use https/.test(String(remoteHttp?.message)), String(remoteHttp?.message));

  // --- Download cancellation: updateSchema() hands fetchJson the progress
  // notification's token; the in-flight request must abort and never retry.
  const fakeToken = (cancelAfterMs?: number): any => {
    const token: any = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        if (cancelAfterMs !== undefined) {
          setTimeout(() => { token.isCancellationRequested = true; fn(); }, cancelAfterMs);
        }
        return { dispose(): void { /* not observed by the stand-in */ } };
      }
    };
    return token;
  };
  const cancelRequests: string[] = [];
  const cancelServer = http.createServer((req: any, res: any) => {
    cancelRequests.push(req.url);
    // Trickle the body: headers immediately, end only after a cancellation
    // (50 ms) could plausibly have fired.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
    setTimeout(() => res.end('"done"}'), 300);
  });
  await new Promise<void>(resolve => cancelServer.listen(0, '127.0.0.1', resolve));
  const cancelBase = `http://127.0.0.1:${cancelServer.address().port}`;

  const preCancelled = fakeToken();
  preCancelled.isCancellationRequested = true;
  const preErr: any = await fetchJson(`${cancelBase}/x`, preCancelled).then(() => null, (e: any) => e);
  check('fetchJson: pre-cancelled token -> rejected before any request',
    /cancelled/i.test(String(preErr?.message)) && cancelRequests.length === 0, `${preErr?.message} (requests: ${cancelRequests.length})`);

  const midErr: any = await fetchJson(`${cancelBase}/x`, fakeToken(50)).then(() => null, (e: any) => e);
  check('fetchJson: mid-flight cancellation -> request aborted, no retry',
    /cancelled/i.test(String(midErr?.message)) && cancelRequests.length === 1, `${midErr?.message} (requests: ${cancelRequests.length})`);

  const live = await fetchJson(`${cancelBase}/x`, fakeToken());
  check('fetchJson: non-cancelled token -> normal fetch', live.partial === 'done', JSON.stringify(live));

  await new Promise<void>(resolve => cancelServer.close(() => resolve()));

  finish(SUITE);
}

void suiteTest();
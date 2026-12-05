"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Tests for src/extension.ts (schema validation + document recognition).
 *
 * extension.ts requires the `vscode` API, which only exists inside a VS Code
 * host. Instead of launching one, this suite hooks Module._load and serves a
 * minimal stub for any `require('vscode')`, letting the real extension code
 * run under plain Node (against the compiled out/extension.js). Run with
 * `npm test`.
 */
const path = __importStar(require("path"));
// Required with require() (not import) so that Module._load stays writable:
// an `import * as` namespace copy would be read-only under esModuleInterop.
const Module = require('module');
const repo = path.join(__dirname, '..', '..');
// Minimal stand-ins for the vscode geometry classes used by the extension.
class Position {
    constructor(line, character) { this.line = line; this.character = character; }
}
class Range {
    constructor(a, b) { this.start = a; this.end = b; }
}
class Diagnostic {
    constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; }
}
// Stub of the subset of the vscode API the extension touches.
const stubVscode = {
    Position, Range, Diagnostic,
    Hover: function (contents) { this.contents = contents; },
    MarkdownString: function (value) { this.value = value; },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    languages: {
        createDiagnosticCollection: () => ({ set() { }, delete() { } }),
        registerHoverProvider: () => ({ dispose() { } })
    },
    workspace: {
        onDidOpenTextDocument: () => ({ dispose() { } }),
        onDidChangeTextDocument: () => ({ dispose() { } }),
        onDidCloseTextDocument: () => ({ dispose() { } }),
        textDocuments: [],
        getConfiguration: () => ({ get: () => undefined })
    },
    commands: { registerCommand: () => ({ dispose() { } }) },
    window: {
        showErrorMessage: async () => { },
        showInformationMessage: async () => { },
        createOutputChannel: () => ({ appendLine() { }, show() { }, dispose() { } })
    }
};
// Redirect every `require('vscode')` (including transitive ones) to the stub.
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'vscode')
        return stubVscode;
    return origLoad.apply(this, [request, ...rest]);
};
// Loaded with require() (not import) so the Module._load hook above is in
// place before vscode is first requested.
const ext = require(path.join(repo, 'out', 'extension.js'));
// Activation context good enough for loadValidator() to pick the bundled schema.
const context = {
    subscriptions: [],
    asAbsolutePath: (p) => path.join(repo, p),
    globalState: { get: () => undefined, update: async () => { } }
};
ext.activate(context);
const validSample = `name: my-stack
version: "3.9"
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
 * Build a fake TextDocument exposing just what the extension uses, including
 * a real offset -> line/character conversion (positionAt) so diagnostics can
 * be checked against exact lines.
 */
function fakeDoc(text, overrides = {}) {
    const lines = text.split('\n');
    const lineStarts = [];
    let pos = 0;
    for (const line of lines) {
        lineStarts.push(pos);
        pos += line.length + 1;
    }
    return Object.assign({
        languageId: 'docker-compose',
        fileName: '/proj/compose.yaml',
        uri: { fsPath: '/proj/compose.yaml' },
        getText: () => text,
        positionAt(offset) {
            let lo = 0, hi = lineStarts.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (lineStarts[mid] <= offset)
                    lo = mid;
                else
                    hi = mid - 1;
            }
            return new Position(lo, offset - lineStarts[lo]);
        }
    }, overrides);
}
let failures = 0;
function check(label, cond, extra) {
    console.log((cond ? 'PASS' : 'FAIL'), label, extra || '');
    if (!cond)
        failures++;
}
// A fully valid file must produce no diagnostics at all.
const okDiags = ext.validateText(fakeDoc(validSample));
check('valid file -> 0 diagnostics', okDiags.length === 0, JSON.stringify(okDiags.map((d) => d.message)));
// Type violation: replicas must be an integer, not a boolean.
const typeDiags = ext.validateText(fakeDoc(badType));
check('bad type -> 1 diagnostic', typeDiags.length === 1, JSON.stringify(typeDiags.map((d) => d.message)));
check('bad type -> message mentions type', typeDiags.length === 1 && /integer|string/i.test(typeDiags[0].message), typeDiags.length && typeDiags[0].message);
const typeLine = badType.split('\n').findIndex(l => l.includes('replicas: true'));
check('bad type -> points at the replicas value line', typeDiags.length === 1 && typeDiags[0].range.start.line === typeLine, `expected ${typeLine + 1}, got ${typeDiags.length && typeDiags[0].range.start.line + 1}`);
// Unknown top-level key: nothing in the schema matches "servicesz".
const topDiags = ext.validateText(fakeDoc(badTopKey));
check('unknown top-level key -> 1 diagnostic', topDiags.length >= 1, JSON.stringify(topDiags.map((d) => d.message)));
check('unknown top-level key -> line 1', topDiags.length >= 1 && topDiags[0].range.start.line === 0, `got line ${topDiags.length && topDiags[0].range.start.line + 1}`);
// Unknown property inside a service: the diagnostic must underline the key.
const propDiags = ext.validateText(fakeDoc(badUnknownProp));
check('unknown service key -> 1 diagnostic', propDiags.length >= 1, JSON.stringify(propDiags.map((d) => d.message)));
check('unknown service key -> line 4', propDiags.length >= 1 && propDiags[0].range.start.line === 3, `got line ${propDiags.length && propDiags[0].range.start.line + 1}`);
// Broken YAML: syntax errors are reported (as "Invalid YAML") and stop
// schema validation until fixed.
const yamlDiags = ext.validateText(fakeDoc(invalidYaml));
check('invalid YAML -> at least 1 diagnostic', yamlDiags.length >= 1, JSON.stringify(yamlDiags.map((d) => d.message)));
check('invalid YAML -> messages say Invalid YAML', yamlDiags.length >= 1 && yamlDiags.every((d) => /Invalid YAML/.test(d.message)));
// Document recognition: language id OR compose file name (.yaml only).
check('isComposeDocument: docker-compose language id', ext.isComposeDocument(fakeDoc(validSample)) !== null);
check('isComposeDocument: yaml language but compose file name', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/docker-compose.override.yaml' })) !== null);
check('isComposeDocument: yaml language, .j2 template file name', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/compose.prod.yaml.j2' })) !== null);
check('isComposeDocument: .yml files are not matched (yaml-only recognition)', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/docker-compose.yml' })) === null);
check('isComposeDocument: yaml language, compose.dev.yaml file name', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: 'compose.dev.yaml' })) !== null);
check('isComposeDocument: unrelated yaml file rejected', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'yaml', fileName: '/a/b/pipeline.yml' })) === null);
check('isComposeDocument: unrelated language and file name rejected', ext.isComposeDocument(fakeDoc(validSample, { languageId: 'json', fileName: '/a/b/data.json' })) === null);
if (failures > 0) {
    console.log(`FAILURES: ${failures}`);
    process.exit(1);
}
console.log('extension.test: ALL-PASS');
//# sourceMappingURL=extension.test.js.map
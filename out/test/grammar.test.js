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
 * Tests for the injection grammar (syntaxes/docker-compose.tmLanguage.json).
 *
 * Tokenizes a representative compose file with the real TextMate engine
 * (vscode-textmate + the Oniguruma WASM regex engine — the same engine VS
 * Code uses) and asserts, scope by scope, that:
 * - the injection rules land on the expected tokens (top-level keys,
 *   second-layer element keys, attribute keys, enum values, ${VAR}), and
 * - the bundled base YAML grammar is unaffected (comments, strings, numbers,
 *   booleans, mapping keys still get their own scopes).
 *
 * Run with `npm test`.
 */
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const vscodeTextmate = __importStar(require("vscode-textmate"));
const oniguruma = __importStar(require("vscode-oniguruma"));
const repo = path.join(__dirname, '..', '..');
// Sample covering every injection rule and the base YAML constructs. Note
// the escaped \${HOME} so the template literal keeps the literal ${...} text.
const sample = `# docker-compose syntax test
name: my-stack
version: "3.9"
x-common: &default
  restart: unless-stopped
  environment:
    - HOME=\${HOME}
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
/**
 * Load both grammars into a Registry (getInjections — not `injections` — is
 * what wires the injection grammar into the base grammar in vscode-textmate)
 * and tokenize the sample line by line, collecting every token text per scope.
 */
async function tokenize(sampleText) {
    await oniguruma.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
    const onigLib = Promise.resolve({
        createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
        createOnigString: (s) => new oniguruma.OnigString(s)
    });
    const registry = new vscodeTextmate.Registry({
        onigLib,
        getInjections: (scopeName) => scopeName === 'source.docker-compose' ? ['injection.docker-compose'] : [],
        loadGrammar: async (scopeName) => {
            if (scopeName === 'source.docker-compose') {
                return vscodeTextmate.parseRawGrammar(fs.readFileSync(path.join(repo, 'syntaxes/yaml.tmLanguage'), 'utf8'), 'yaml.tmLanguage');
            }
            if (scopeName === 'injection.docker-compose') {
                return vscodeTextmate.parseRawGrammar(fs.readFileSync(path.join(repo, 'syntaxes/docker-compose.tmLanguage.json'), 'utf8'), 'docker-compose.tmLanguage.json');
            }
            return null;
        }
    });
    const grammar = await registry.loadGrammar('source.docker-compose');
    if (!grammar)
        throw new Error('source.docker-compose grammar failed to load');
    let ruleStack = vscodeTextmate.INITIAL;
    const found = {};
    for (const line of sampleText.split(/\r?\n/)) {
        const result = grammar.tokenizeLine(line, ruleStack);
        ruleStack = result.ruleStack;
        for (const token of result.tokens) {
            const text = line.slice(token.startIndex, token.endIndex);
            for (const scope of token.scopes) {
                (found[scope] = found[scope] || new Set()).add(text);
            }
        }
    }
    return found;
}
let failures = 0;
function check(label, cond, extra) {
    console.log((cond ? 'PASS' : 'FAIL'), label, extra || '');
    if (!cond)
        failures++;
}
(async () => {
    const found = await tokenize(sample);
    // Every listed token must appear under its injection scope.
    const checks = [
        ['keyword.control.docker-compose', ['services', 'networks', 'volumes', 'name', 'x-common']],
        ['entity.name.type.docker-compose', ['web', 'db', 'frontend', 'data']],
        ['entity.name.function.docker-compose', ['image', 'build', 'depends_on', 'healthcheck', 'external', 'driver', 'restart', 'environment', 'volumes']],
        ['constant.character.docker-compose', ['condition', 'aliases', 'test', 'interval', 'replicas', 'resources', 'limits']],
        ['constant.character.set.regexp.docker-compose', ['always', 'unless-stopped', 'service_healthy']],
        ['variable.other.docker-compose', ['${HOME}']]
    ];
    for (const [scope, needles] of checks) {
        const got = found[scope] || new Set();
        const missing = needles.filter(n => !got.has(n));
        check(`injection scope ${scope}`, missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : got.size + ' distinct tokens');
    }
    // Second-layer element scope: service/network/volume names get it, known
    // attribute keys (image, context, deploy) do not.
    const elementKeys = found['entity.name.type.docker-compose'] || new Set();
    check('element keys: second-layer service/network names scoped, attribute keys not', ['web', 'db', 'frontend', 'data'].every(k => elementKeys.has(k)) &&
        !elementKeys.has('image') && !elementKeys.has('context') && !elementKeys.has('deploy'), [...elementKeys].join(', '));
    // Include-order precedence: at exactly 2 spaces, an attribute key matches
    // both element and attribute patterns, and attribute-keys (listed first)
    // must win.
    const attributeKeys = found['entity.name.function.docker-compose'] || new Set();
    check('attribute keys: 2-space attribute keys resolve to attribute scope (include-order precedence)', attributeKeys.has('restart') && attributeKeys.has('environment') && !elementKeys.has('restart'));
    // The bundled YAML fork must keep doing its job underneath the injections.
    const commentTokens = [...(found['comment.line.number-sign.docker-compose'] || new Set())];
    check('base YAML: comments still highlighted', commentTokens.some(t => t.includes('syntax test')), commentTokens.join(' | '));
    check('base YAML: double-quoted strings still highlighted', (found['string.quoted.double.docker-compose'] || new Set()).has('8080:80') &&
        (found['string.quoted.double.docker-compose'] || new Set()).has('3.9'));
    check('base YAML: numbers still highlighted', (found['constant.numeric.integer.docker-compose'] || new Set()).has('3'));
    check('base YAML: booleans still highlighted', (found['constant.language.boolean.docker-compose'] || new Set()).has('true'));
    check('base YAML: mapping keys still highlighted', (found['entity.name.tag.docker-compose'] || new Set()).has('db'));
    if (failures > 0) {
        console.log(`FAILURES: ${failures}`);
        process.exit(1);
    }
    console.log('grammar.test: ALL-PASS');
})().catch((error) => {
    console.error('ERROR:', error.message);
    process.exit(2);
});
//# sourceMappingURL=grammar.test.js.map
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
exports.activate = activate;
exports.deactivate = deactivate;
exports.isComposeDocument = isComposeDocument;
exports.validateText = validateText;
exports.provideHover = provideHover;
/**
 * Docker Compose Syntax — extension entry point.
 *
 * Responsibilities:
 * - Validate compose files against the official compose-spec JSON schema
 *   (JSON Schema draft 2020-12) using ajv, and report errors as diagnostics.
 * - Provide hover documentation for Compose keys and values, resolved from
 *   the same schema (see ./hover for the schema-walking logic).
 * - Expose the "Update Compose Schema" and "Show Output Log" commands.
 */
const fs = __importStar(require("fs"));
const https = __importStar(require("https"));
const vscode = __importStar(require("vscode"));
const _2020_1 = require("ajv/dist/2020");
const YAML = __importStar(require("yaml"));
const hover_1 = require("./hover");
/** Source name shown next to diagnostics in the Problems panel. */
const DIAGNOSTIC_SOURCE = 'docker-compose-syntax';
/** Key under context.globalState where a user-downloaded schema is cached. */
const SCHEMA_STATE_KEY = 'dockerComposeSyntax.customSchema';
/** Upper bound on diagnostics reported per document. */
const MAX_DIAGNOSTICS = 50;
/** Files larger than this (bytes) are skipped to keep the extension responsive. */
const MAX_FILE_BYTES = 2000000;
/**
 * Fallback recognition when the language id is plain `yaml` (e.g. claimed by
 * another extension or a files.associations entry): match compose file names
 * such as compose.yaml, docker-compose.override.yaml or compose.prod.yaml.j2.
 * Deliberately .yaml-only — .yml files are not claimed.
 */
const COMPOSE_FILENAME_PATTERN = /^(?:docker-)?compose[\w.-]*\.yaml(?:\.j2)?$/i;
let validator = null;
/** Diagnostic collection shared by all validated documents. */
let diagnostics = null;
/** Output channel used by log() for activation and validation traces. */
let outputChannel = null;
/** The currently active schema object (also used by the hover provider). */
let schema = null;
/** Parsed YAML ASTs keyed by "uri#version" so hovers avoid re-parsing. */
const yamlDocCache = new Map();
/** Append a timestamped line to the output channel (no-op before activation). */
function log(message) {
    if (outputChannel) {
        outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
    }
}
/** Extension entry point: wire up diagnostics, commands and the hover provider. */
function activate(context) {
    diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
    outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
    context.subscriptions.push(diagnostics, outputChannel);
    loadValidator(context);
    log(`extension activated (schema: ${validator ? validator.version : 'NOT LOADED'})`);
    context.subscriptions.push(
    // Validate every compose document as soon as it is opened or edited.
    vscode.workspace.onDidOpenTextDocument(validateDocument), vscode.workspace.onDidChangeTextDocument(event => {
        // The cached AST is stale once the document version changes.
        yamlDocCache.delete(documentCacheKey(event.document));
        validateDocument(event.document);
    }), vscode.workspace.onDidCloseTextDocument(document => {
        diagnostics.delete(document.uri);
        yamlDocCache.delete(documentCacheKey(document));
    }), vscode.commands.registerCommand('docker-compose-syntax.updateSchema', () => updateSchema(context)), vscode.commands.registerCommand('docker-compose-syntax.showOutput', () => outputChannel.show(true)), vscode.languages.registerHoverProvider(hoverSelector(), {
        provideHover: (document, position) => provideHover(document, position)
    }));
    // Validate documents that were already open before activation.
    vscode.workspace.textDocuments.forEach(validateDocument);
}
function deactivate() { }
/**
 * Build the schema validator: prefer a schema previously downloaded with the
 * "Update Compose Schema" command (cached in globalState), fall back to the
 * bundled schemas/compose-spec.json. Compiling with Ajv2020 also acts as a
 * sanity check on the schema itself.
 */
function loadValidator(context) {
    let loadedSchema = null;
    const stored = context.globalState.get(SCHEMA_STATE_KEY);
    if (typeof stored === 'string') {
        try {
            loadedSchema = JSON.parse(stored);
        }
        catch (error) {
            loadedSchema = null;
        }
    }
    if (!loadedSchema) {
        try {
            loadedSchema = JSON.parse(fs.readFileSync(context.asAbsolutePath('schemas/compose-spec.json'), 'utf8'));
        }
        catch (error) {
            console.error(`[${DIAGNOSTIC_SOURCE}] cannot load bundled schema:`, error.message);
            log(`ERROR: cannot load bundled schema: ${error.message}`);
            validator = null;
            return;
        }
    }
    if (!loadedSchema) {
        validator = null;
        return;
    }
    try {
        // allErrors: report every violation, strict: false to tolerate the
        // spec's informal keywords, allowUnionTypes for array "type" values.
        const ajv = new _2020_1.Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true });
        validator = { validate: ajv.compile(loadedSchema), version: loadedSchema.$id || 'compose_spec.json' };
        schema = loadedSchema;
    }
    catch (error) {
        console.error(`[${DIAGNOSTIC_SOURCE}] cannot compile schema:`, error.message);
        log(`ERROR: cannot compile schema: ${error.message}`);
        validator = null;
    }
}
/**
 * "Update Compose Schema" command: fetch the schema from the configured URL,
 * verify it still compiles before replacing the working copy, then persist it
 * in globalState and re-validate every open document.
 */
async function updateSchema(context) {
    const url = vscode.workspace
        .getConfiguration('dockerComposeSyntax')
        .get('schemaUrl', 'https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json');
    let downloaded;
    try {
        downloaded = await fetchJson(url);
    }
    catch (error) {
        await vscode.window.showErrorMessage(`Docker Compose Syntax: could not fetch schema from ${url}: ${error.message}`);
        return;
    }
    try {
        new _2020_1.Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true }).compile(downloaded);
    }
    catch (error) {
        await vscode.window.showErrorMessage(`Docker Compose Syntax: downloaded schema is not valid: ${error.message}`);
        return;
    }
    await context.globalState.update(SCHEMA_STATE_KEY, JSON.stringify(downloaded));
    loadValidator(context);
    revalidateAll();
    await vscode.window.showInformationMessage(`Docker Compose Syntax: schema updated (${validator.version})`);
}
/** Minimal HTTPS GET returning the parsed JSON body, following up to 3 redirects. */
function fetchJson(url, redirects = 3) {
    return new Promise((resolve, reject) => {
        const request = https.get(url, response => {
            if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && redirects > 0) {
                response.resume();
                resolve(fetchJson(new URL(response.headers.location, url).toString(), redirects - 1));
                return;
            }
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error(`HTTP ${response.statusCode}`));
                return;
            }
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => (body += chunk));
            response.on('end', () => {
                try {
                    resolve(JSON.parse(body));
                }
                catch (error) {
                    reject(error);
                }
            });
        });
        request.on('error', reject);
        request.setTimeout(15000, () => request.destroy(new Error('timeout')));
    });
}
/**
 * Decide whether a document should be validated, and return the reason for
 * logging. Matches either the dedicated `docker-compose` language id or a
 * compose file name (when the language id is plain `yaml`). Returns null for
 * documents this extension should ignore.
 */
function isComposeDocument(document) {
    if (document.languageId === 'docker-compose') {
        return 'docker-compose language id';
    }
    const fileName = String(document.fileName || '').split(/[\\/]/).pop();
    if (fileName && COMPOSE_FILENAME_PATTERN.test(fileName)) {
        return `file name match (${fileName})`;
    }
    return null;
}
/** Validate one document if it is a compose file, replacing its diagnostics. */
function validateDocument(document) {
    const reason = isComposeDocument(document);
    if (!reason || !diagnostics) {
        return;
    }
    if (document.getText().length > MAX_FILE_BYTES) {
        log(`${document.uri.fsPath}: skipped validation (file larger than 2 MB)`);
        return;
    }
    const result = validateText(document);
    log(`${document.uri.fsPath} [${document.languageId}, matched by ${reason}]: ${result.length} diagnostic(s)`);
    diagnostics.set(document.uri, result);
}
/** Re-validate every currently open document (used after a schema update). */
function revalidateAll() {
    vscode.workspace.textDocuments.forEach(validateDocument);
}
/**
 * Core validation: parse the text with the `yaml` package (keeping source
 * tokens so node ranges are available), report YAML syntax errors first, and
 * only run the ajv schema validation once the document is syntactically valid
 * — ajv errors on a broken AST would be misleading.
 */
function validateText(document) {
    if (!validator) {
        return [];
    }
    let yamlDoc;
    try {
        yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true });
    }
    catch (error) {
        return [
            makeDiagnostic(document, new vscode.Range(0, 0, 1, 0), `Invalid YAML: ${error.message}`)
        ];
    }
    const result = [];
    for (const error of yamlDoc.errors.slice(0, MAX_DIAGNOSTICS)) {
        const range = rangeFromOffsets(document, error.pos && error.pos[0], error.pos && error.pos[1]);
        result.push(makeDiagnostic(document, range, `Invalid YAML: ${error.message.split('\n')[0]}`));
    }
    if (yamlDoc.errors.length > 0) {
        return result;
    }
    if (!validator.validate(yamlDoc.toJS())) {
        for (const error of validator.validate.errors || []) {
            result.push(makeDiagnostic(document, rangeForError(document, yamlDoc, error), error.message || String(error.keyword || 'schema validation failed')));
            if (result.length >= MAX_DIAGNOSTICS) {
                break;
            }
        }
    }
    return result;
}
/**
 * Map an ajv error onto the YAML node it should underline.
 *
 * - `required` / `additionalProperties` / `unevaluatedProperties` errors point
 *   at the missing or offending KEY, so the key name is appended to the path
 *   and (when available) the key node's own range is used.
 * - Other errors underline the node at error.instancePath, walking up to the
 *   closest existing ancestor if the node itself is not in the document.
 */
function rangeForError(document, yamlDoc, error) {
    const keys = (error.instancePath || '')
        .split('/')
        .filter(Boolean)
        .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
        .map(toKey);
    if (error.keyword === 'required' && error.params && error.params.missingProperty) {
        keys.push(toKey(error.params.missingProperty));
    }
    const extraProperty = (error.params && error.params.additionalProperty) ||
        (error.params && error.params.unevaluatedProperty);
    if ((error.keyword === 'additionalProperties' || error.keyword === 'unevaluatedProperties') && extraProperty) {
        keys.push(toKey(extraProperty));
        // Prefer the precise range of the offending key node itself.
        const parent = getNode(yamlDoc, keys.slice(0, -1));
        const keyNode = parent && parent.items
            ? parent.items.find((item) => item.key && String(item.key.value) === String(extraProperty))
            : null;
        if (keyNode && keyNode.key && Array.isArray(keyNode.key.range)) {
            return rangeFromOffsets(document, keyNode.key.range[0], keyNode.key.range[keyNode.key.range.length - 1]);
        }
    }
    let node = getNode(yamlDoc, keys);
    if (!node) {
        // The node may not exist (e.g. missing required property): underline the
        // closest ancestor that does.
        const ancestors = keys.slice();
        while (ancestors.length && !node) {
            ancestors.pop();
            node = getNode(yamlDoc, ancestors);
        }
    }
    if (node && Array.isArray(node.range)) {
        return rangeFromOffsets(document, node.range[0], node.range[node.range.length - 1]);
    }
    return new vscode.Range(0, 0, 0, 1);
}
/** Look up a node by key path in the YAML AST, returning null on any failure. */
function getNode(yamlDoc, keys) {
    try {
        return yamlDoc.getIn(keys, true);
    }
    catch (error) {
        return null;
    }
}
/** Convert a JSON Pointer segment to a map key: numeric segments become array indices. */
function toKey(segment) {
    return /^\d+$/.test(segment) ? Number(segment) : segment;
}
/** Convert byte offsets into a Range, falling back to the document start. */
function rangeFromOffsets(document, start, end) {
    if (typeof start !== 'number' || typeof end !== 'number' || start >= end) {
        return new vscode.Range(0, 0, 0, 1);
    }
    return new vscode.Range(document.positionAt(start), document.positionAt(end));
}
/** Build an error-severity diagnostic stamped with this extension's source. */
function makeDiagnostic(document, range, message) {
    const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
    diagnostic.source = DIAGNOSTIC_SOURCE;
    return diagnostic;
}
/** Cache key identifying a specific version of a document. */
function documentCacheKey(document) {
    return `${document.uri.toString()}#${document.version}`;
}
/**
 * Parse (or fetch from cache) the YAML AST for a document. Hovers fire on
 * every cursor move, so the cache keyed by "uri#version" avoids re-parsing
 * the same text repeatedly; the cache is reset once it grows past 50 entries.
 */
function getYamlDoc(document) {
    const key = documentCacheKey(document);
    if (yamlDocCache.has(key)) {
        return yamlDocCache.get(key);
    }
    let yamlDoc = null;
    try {
        yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true });
    }
    catch (error) {
        yamlDoc = null;
    }
    if (yamlDocCache.size > 50) {
        yamlDocCache.clear();
    }
    yamlDocCache.set(key, yamlDoc);
    return yamlDoc;
}
/**
 * Document selector for the hover provider: dedicated-language files plus
 * plain-yaml files whose names match the compose patterns (same .yaml-only
 * recognition as the validator).
 */
function hoverSelector() {
    return [
        { language: 'docker-compose' },
        { language: 'yaml', pattern: '**/compose*.yaml' },
        { language: 'yaml', pattern: '**/compose*.yaml.j2' },
        { language: 'yaml', pattern: '**/docker-compose*.yaml' },
        { language: 'yaml', pattern: '**/docker-compose*.yaml.j2' }
    ];
}
/**
 * Hover provider: resolve the key path under the cursor, look it up in the
 * schema, and render path + description + type + allowed values as Markdown.
 */
function provideHover(document, position) {
    if (!schema) {
        return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
        return null;
    }
    const segments = (0, hover_1.pathAtOffset)(yamlDoc, document.offsetAt(position));
    if (!segments || segments.length === 0) {
        return null;
    }
    const schemaNode = (0, hover_1.lookupSchemaPath)(schema, segments);
    const text = (0, hover_1.buildHoverText)(schemaNode, segments);
    if (!text) {
        return null;
    }
    const markdown = new vscode.MarkdownString(text);
    markdown.isTrusted = false;
    return new vscode.Hover(markdown);
}
//# sourceMappingURL=extension.js.map
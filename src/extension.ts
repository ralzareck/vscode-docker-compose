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
import * as fs from 'fs';
import * as https from 'https';
import * as vscode from 'vscode';
import { Ajv2020 } from 'ajv/dist/2020';
import * as YAML from 'yaml';
import { pathAtOffset, lookupSchemaPath, buildHoverText } from './hover';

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

/**
 * ajv configuration shared by the bundled and downloaded schema compilations:
 * allErrors reports every violation, strict: false tolerates the spec's
 * informal keywords, allowUnionTypes accepts array "type" values.
 */
const AJV_OPTIONS = { allErrors: true, strict: false, allowUnionTypes: true };

/** Compiled ajv validator, or null if loading/compilation failed. */
interface Validator {
  validate: ReturnType<Ajv2020['compile']>;
  version: string;
}

let validator: Validator | null = null;
/** Diagnostic collection shared by all validated documents. */
let diagnostics: vscode.DiagnosticCollection | null = null;
/** Output channel used by log() for activation and validation traces. */
let outputChannel: vscode.OutputChannel | null = null;
/** The currently active schema object (also used by the hover provider). */
let schema: Record<string, any> | null = null;
/** Parsed YAML ASTs keyed by "uri#version" so hovers avoid re-parsing. */
const yamlDocCache = new Map<string, any>();

/** Append a timestamped line to the output channel (no-op before activation). */
function log(message: string): void {
  if (outputChannel) {
    outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
  }
}

/** Extension entry point: wire up diagnostics, commands and the hover provider. */
export function activate(context: vscode.ExtensionContext): void {
  diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
  context.subscriptions.push(diagnostics, outputChannel);

  loadValidator(context);
  log(`extension activated (schema: ${validator ? validator.version : 'NOT LOADED'})`);

  context.subscriptions.push(
    // Validate every compose document as soon as it is opened or edited.
    vscode.workspace.onDidOpenTextDocument(validateDocument),
    vscode.workspace.onDidChangeTextDocument(event => {
      // The cached AST is stale once the document version changes.
      yamlDocCache.delete(documentCacheKey(event.document));
      validateDocument(event.document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      diagnostics!.delete(document.uri);
      yamlDocCache.delete(documentCacheKey(document));
    }),
    vscode.commands.registerCommand('docker-compose-syntax.updateSchema', () => updateSchema(context)),
    vscode.commands.registerCommand('docker-compose-syntax.showOutput', () => outputChannel!.show(true)),
    vscode.languages.registerHoverProvider(hoverSelector(), {
      provideHover: (document: vscode.TextDocument, position: vscode.Position) => provideHover(document, position)
    })
  );

  // Validate documents that were already open before activation.
  vscode.workspace.textDocuments.forEach(validateDocument);
}

export function deactivate(): void {}

/** Parse a JSON string, returning null on anything that is not valid JSON. */
function parseSchemaJson(text: string | undefined | null): Record<string, any> | null {
  if (typeof text !== 'string') {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Build the schema validator: prefer a schema previously downloaded with the
 * "Update Compose Schema" command (cached in globalState), fall back to the
 * bundled schemas/compose-spec.json. Compiling with Ajv2020 also acts as a
 * sanity check on the schema itself.
 */
function loadValidator(context: vscode.ExtensionContext): void {
  let loadedSchema = parseSchemaJson(context.globalState.get<string>(SCHEMA_STATE_KEY));
  if (!loadedSchema) {
    try {
      loadedSchema = parseSchemaJson(fs.readFileSync(context.asAbsolutePath('schemas/compose-spec.json'), 'utf8'));
    } catch (error: any) {
      console.error(`[${DIAGNOSTIC_SOURCE}] cannot load bundled schema:`, error.message);
      log(`ERROR: cannot load bundled schema: ${error.message}`);
    }
  }
  if (!loadedSchema) {
    validator = null;
    return;
  }
  try {
    validator = {
      validate: new Ajv2020(AJV_OPTIONS).compile(loadedSchema),
      version: loadedSchema.$id || 'compose_spec.json'
    };
    schema = loadedSchema;
  } catch (error: any) {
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
async function updateSchema(context: vscode.ExtensionContext): Promise<void> {
  const url: string = vscode.workspace
    .getConfiguration('dockerComposeSyntax')
    .get('schemaUrl', 'https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json');

  let downloaded: Record<string, any>;
  try {
    downloaded = await fetchJson(url);
  } catch (error: any) {
    await vscode.window.showErrorMessage(`Docker Compose Syntax: could not fetch schema from ${url}: ${error.message}`);
    return;
  }

  try {
    new Ajv2020(AJV_OPTIONS).compile(downloaded);
  } catch (error: any) {
    await vscode.window.showErrorMessage(`Docker Compose Syntax: downloaded schema is not valid: ${error.message}`);
    return;
  }

  await context.globalState.update(SCHEMA_STATE_KEY, JSON.stringify(downloaded));
  loadValidator(context);
  revalidateAll();
  await vscode.window.showInformationMessage(`Docker Compose Syntax: schema updated (${validator!.version})`);
}

/** Minimal HTTPS GET returning the parsed JSON body, following up to 3 redirects. */
function fetchJson(url: string, redirects = 3): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const request = https.get(url, response => {
      if (response.statusCode! >= 300 && response.statusCode! < 400 && response.headers.location && redirects > 0) {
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
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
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
export function isComposeDocument(document: vscode.TextDocument): string | null {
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
function validateDocument(document: vscode.TextDocument): void {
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
function revalidateAll(): void {
  vscode.workspace.textDocuments.forEach(validateDocument);
}

/**
 * Core validation: parse the text with the `yaml` package (keeping source
 * tokens so node ranges are available), report YAML syntax errors first, and
 * only run the ajv schema validation once the document is syntactically valid
 * — ajv errors on a broken AST would be misleading.
 */
export function validateText(document: vscode.TextDocument): vscode.Diagnostic[] {
  if (!validator) {
    return [];
  }
  let yamlDoc: YAML.Document.Parsed;
  try {
    yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true });
  } catch (error: any) {
    return [
      makeDiagnostic(document, new vscode.Range(0, 0, 1, 0), `Invalid YAML: ${error.message}`)
    ];
  }

  const result: vscode.Diagnostic[] = [];
  for (const error of yamlDoc.errors.slice(0, MAX_DIAGNOSTICS)) {
    const range = rangeFromOffsets(document, error.pos && error.pos[0], error.pos && error.pos[1]);
    result.push(makeDiagnostic(document, range, `Invalid YAML: ${error.message.split('\n')[0]}`));
  }
  if (yamlDoc.errors.length > 0) {
    return result;
  }

  if (!validator.validate(yamlDoc.toJS())) {
    for (const error of validator.validate.errors || []) {
      result.push(makeDiagnostic(document, rangeForError(document, yamlDoc, error), error.message || error.keyword || 'schema validation failed'));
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
function rangeForError(document: vscode.TextDocument, yamlDoc: YAML.Document.Parsed, error: any): vscode.Range {
  const keys: Array<string | number> = (error.instancePath || '')
    .split('/')
    .filter(Boolean)
    .map((segment: string) => toKey(segment.replace(/~1/g, '/').replace(/~0/g, '~')));

  if (error.keyword === 'required' && error.params && error.params.missingProperty) {
    keys.push(toKey(error.params.missingProperty));
  }
  const extraProperty: string | undefined =
    (error.params && error.params.additionalProperty) ||
    (error.params && error.params.unevaluatedProperty);
  if ((error.keyword === 'additionalProperties' || error.keyword === 'unevaluatedProperties') && extraProperty) {
    keys.push(toKey(extraProperty));
    // Prefer the precise range of the offending key node itself.
    const parent = getNode(yamlDoc, keys.slice(0, -1));
    const keyNode = parent && parent.items
      ? parent.items.find((item: any) => item.key && String(item.key.value) === String(extraProperty))
      : null;
    const keyRange = keyNode && keyNode.key ? nodeRange(document, keyNode.key) : null;
    if (keyRange) {
      return keyRange;
    }
  }

  // The node may not exist (e.g. missing required property): underline the
  // closest ancestor that does.
  let node = getNode(yamlDoc, keys);
  for (let depth = keys.length; !node && depth > 0; depth--) {
    node = getNode(yamlDoc, keys.slice(0, depth - 1));
  }
  return nodeRange(document, node) ?? new vscode.Range(0, 0, 0, 1);
}

/** Range of a YAML AST node, or null when the node has no source range. */
function nodeRange(document: vscode.TextDocument, node: any): vscode.Range | null {
  return node && Array.isArray(node.range)
    ? rangeFromOffsets(document, node.range[0], node.range[node.range.length - 1])
    : null;
}

/** Look up a node by key path in the YAML AST, returning null on any failure. */
function getNode(yamlDoc: YAML.Document.Parsed, keys: Array<string | number>): any {
  try {
    return yamlDoc.getIn(keys, true);
  } catch (error) {
    return null;
  }
}

/** Convert a JSON Pointer segment to a map key: numeric segments become array indices. */
function toKey(segment: string): string | number {
  return /^\d+$/.test(segment) ? Number(segment) : segment;
}

/** Convert byte offsets into a Range, falling back to the document start. */
function rangeFromOffsets(document: vscode.TextDocument, start: unknown, end: unknown): vscode.Range {
  if (typeof start !== 'number' || typeof end !== 'number' || start >= end) {
    return new vscode.Range(0, 0, 0, 1);
  }
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

/** Build an error-severity diagnostic stamped with this extension's source. */
function makeDiagnostic(document: vscode.TextDocument, range: vscode.Range, message: string): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
  diagnostic.source = DIAGNOSTIC_SOURCE;
  return diagnostic;
}

/** Cache key identifying a specific version of a document. */
function documentCacheKey(document: vscode.TextDocument): string {
  return `${document.uri.toString()}#${document.version}`;
}

/**
 * Parse (or fetch from cache) the YAML AST for a document. Hovers fire on
 * every cursor move, so the cache keyed by "uri#version" avoids re-parsing
 * the same text repeatedly; the cache is reset once it grows past 50 entries.
 */
function getYamlDoc(document: vscode.TextDocument): any {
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

/**
 * Document selector for the hover provider: dedicated-language files plus
 * plain-yaml files whose names match the compose patterns (same .yaml-only
 * recognition as the validator).
 */
function hoverSelector(): vscode.DocumentSelector {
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
export function provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | null {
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

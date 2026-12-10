/**
 * Schema validation of compose files: decide which documents to validate,
 * run YAML parsing + ajv schema validation, and report errors as
 * diagnostics. The compiled validator comes from ./schema.
 */
import * as vscode from 'vscode';
import * as YAML from 'yaml';
import { DIAGNOSTIC_SOURCE, MAX_ALIAS_COUNT, MAX_DIAGNOSTICS, TEMPLATE_SUFFIX, isComposeFileName, isTooLarge } from './tools/constants';
import { getValidator } from './schema';
import { log } from './tools/logging';

/** Diagnostic collection shared by all validated documents. */
let diagnostics: vscode.DiagnosticCollection | null = null;

/** URI schemes a compose document may live in to be validated: real files,
 * unsaved buffers and remote windows. Read-only views (git diffs, merge
 * editors, extension output) are skipped so their diagnostics do not
 * duplicate the ones on the underlying file. */
const VALID_URI_SCHEMES = ['file', 'untitled', 'vscode-remote'];

/** 
 * Create the shared diagnostic collection (caller pushes it to subscriptions). 
 * @returns The created diagnostic collection.
 */
export function initDiagnostics(): vscode.DiagnosticCollection {
  diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  return diagnostics;
}

/**
 * Decide whether a document should be validated, and return the reason for
 * logging. Matches either the dedicated `docker-compose` language id or a
 * compose file name (when the language id is plain `yaml`; `.yml` names only
 * with the `dockerComposeSyntax.includeYml` setting). Returns null for
 * documents this extension should ignore.
 * @param document The document to check.
 * @returns A string describing why the document is a compose file, or null.
 */
export function isComposeDocument(document: vscode.TextDocument): string | null {
  if (document.languageId === 'docker-compose') {
    return 'language mode docker-compose selected';
  }
  const fileName = String(document.fileName || '').split(/[\\/]/).pop();
  const includeYml = vscode.workspace.getConfiguration('dockerComposeSyntax').get<boolean>('includeYml', false) === true;
  if (fileName && isComposeFileName(fileName, includeYml)) {
    return `file name match (${fileName})`;
  }
  return null;
}

/** 
 * Validate one document if it is a compose file, replacing its diagnostics. 
 * @param document The document to validate.
 */
export function validateDocument(document: vscode.TextDocument): void {
  const reason = isComposeDocument(document);
  if (!reason || !diagnostics) {
    return;
  }
  // Read-only views of compose files (git diff, merge editor, ...): skip so
  // the Problems panel does not list the same errors twice.
  if (!VALID_URI_SCHEMES.includes(document.uri.scheme)) {
    return;
  }
  // Jinja templates are not valid YAML: highlighting still applies, but any
  // {% ... %} / {{ ... }} block would only produce false schema errors.
  if (TEMPLATE_SUFFIX.test(document.fileName || '')) {
    log(`${document.uri.fsPath}: skipped validation (Jinja template)`);
    diagnostics.delete(document.uri);
    return;
  }
  if (isTooLarge(document.getText())) {
    log(`${document.uri.fsPath}: skipped validation (file larger than 2 MB)`);
    // Drop diagnostics from before the file grew: stale errors must not
    // linger once validation is skipped.
    diagnostics.delete(document.uri);
    return;
  }
  let result: vscode.Diagnostic[];
  try {
    result = validateText(document);
  } catch (error: any) {
    // An unexpected failure must neither escape into the VS Code event
    // dispatcher nor leave diagnostics from an older version of the text.
    log(`${document.uri.fsPath}: validation failed: ${error?.stack ?? error}`, 'ERROR');
    diagnostics.delete(document.uri);
    return;
  }
  log(`${document.uri.fsPath} [${document.languageId}, matched by ${reason}]: ${result.length} diagnostic(s)`, "DEBUG");
  diagnostics.set(document.uri, result);
}

/**
 * Core validation: parse the text with the `yaml` package (keeping source
 * tokens so node ranges are available), report YAML syntax errors first, and
 * only run the ajv schema validation once the document is syntactically valid
 * — ajv errors on a broken AST would be misleading.
 * @param document The document to validate.
 * @returns An array of diagnostics, empty when the document is valid.
 */
export function validateText(document: vscode.TextDocument): vscode.Diagnostic[] {
  const currentValidator = getValidator();
  if (!currentValidator) {
    return [];
  }
  let yamlDoc: YAML.Document.Parsed;
  try {
    // merge: true resolves YAML merge keys (<<: *anchor), which Compose files
    // commonly use to share configuration; under YAML 1.2 they would
    // otherwise surface as an ordinary "<<" key and fail schema validation.
    yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true, merge: true });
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
  // An empty or comment-only file is not an error worth reporting.
  if (yamlDoc.contents === null) {
    return result;
  }

  // Warnings first, so they survive the MAX_DIAGNOSTICS cut-off below.
  const obsoleteVersion = obsoleteVersionDiagnostic(document, yamlDoc);
  if (obsoleteVersion) {
    result.push(obsoleteVersion);
  }

  stripComposeTags(yamlDoc);
  let instance: unknown;
  try {
    instance = yamlDoc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
  } catch (error: any) {
    // e.g. "Excessive alias count": report it instead of letting validation
    // die silently with stale diagnostics left on screen.
    return [makeDiagnostic(document, new vscode.Range(0, 0, 1, 0), `Cannot validate: ${error.message}`)];
  }
  if (!currentValidator.validate(instance)) {
    for (const error of filterAjvErrors(currentValidator.validate.errors || [])) {
      result.push(makeDiagnostic(document, rangeForError(document, yamlDoc, error), describeAjvError(error)));
      if (result.length >= MAX_DIAGNOSTICS) {
        break;
      }
    }
  }
  return result;
}

/**
 * The top-level `version:` key is obsolete: the Compose Specification ignores
 * it and `docker compose` prints a warning for it. The schema still accepts it
 * (old files stay valid), so this is a warning, struck through as deprecated,
 * and can be switched off with `dockerComposeSyntax.warnObsoleteVersion`.
 * @param document The document containing the YAML.
 * @param yamlDoc The parsed YAML document.
 * @returns A warning on the `version` key, or null.
 */
function obsoleteVersionDiagnostic(document: vscode.TextDocument, yamlDoc: YAML.Document.Parsed): vscode.Diagnostic | null {
  const enabled = vscode.workspace.getConfiguration('dockerComposeSyntax').get<boolean>('warnObsoleteVersion', true);
  if (enabled === false || !YAML.isMap(yamlDoc.contents) || !yamlDoc.has('version')) {
    return null;
  }
  const range = keyRangeAt(document, yamlDoc, ['version']);
  if (!range) {
    return null;
  }
  const diagnostic = makeDiagnostic(
    document, range,
    "'version' is obsolete: Docker Compose ignores it and prints a warning. Remove it.",
    vscode.DiagnosticSeverity.Warning
  );
  diagnostic.tags = [vscode.DiagnosticTag.Deprecated];
  return diagnostic;
}

/**
 * Compose merges files with the custom YAML tags `!reset` (remove the value
 * inherited from the base file) and `!override` (replace instead of merge).
 * They are valid in any compose file but unknown to the YAML core schema,
 * which would resolve the tagged node to a plain string and fail the JSON
 * schema. For validation they mean: `!override` is just the plain value, and
 * a `!reset` entry does not exist, so it is removed (an `environment: !reset
 * null` must not be validated as `environment: null`). Operates on the
 * parsed AST in place; source ranges of the remaining nodes are untouched.
 * @param yamlDoc The parsed YAML document (mutated).
 */
function stripComposeTags(yamlDoc: YAML.Document.Parsed): void {
  YAML.visit(yamlDoc, {
    Pair(_key, pair: any) {
      return pair.value?.tag === '!reset' ? YAML.visit.REMOVE : undefined;
    },
    Node(_key, node: any) {
      if (node.tag === '!reset') {
        return YAML.visit.REMOVE; // an item of a sequence
      }
      if (node.tag === '!override') {
        node.tag = undefined;
      }
      return undefined;
    }
  });
}

/**
 * The offending key of an additionalProperties / unevaluatedProperties
 * error, or undefined for any other error.
 * @param error The AJV validation error.
 * @returns The extra property name, or undefined.
 */
function extraPropertyOf(error: any): string | undefined {
  if (error.keyword !== 'additionalProperties' && error.keyword !== 'unevaluatedProperties') {
    return undefined;
  }
  return error.params?.additionalProperty ?? error.params?.unevaluatedProperty;
}

/**
 * Drop the false "must NOT have unevaluated properties" errors ajv produces
 * for the siblings of a genuinely broken property. The compose-spec service
 * schema is `allOf: [container_spec, workload_spec]` + `unevaluatedProperties:
 * false`, and ajv discards the property evaluations of an allOf branch that
 * failed: one error inside the service (e.g. `logging:` with an empty value,
 * which must be an object) makes every OTHER property of that same branch
 * surface as bogus unevaluated-properties errors. They are suppressed when a
 * more specific error exists inside the same object; once it is fixed, any
 * real extra property is reported on the next validation pass.
 * @param errors The raw ajv errors.
 * @returns The errors worth reporting.
 */
function filterAjvErrors(errors: any[]): any[] {
  return dropUnevaluatedCascade(dropOneOfNoise(errors));
}

/**
 * Reduce the noise ajv produces for `oneOf` / `anyOf` (compose-spec uses them
 * for every "list or map" key such as depends_on, environment or ports):
 * - the generic "must match exactly one schema in oneOf" parent error says
 *   nothing the branch errors do not, so it is dropped whenever at least one
 *   branch reported its own error at or below the same location;
 * - when the value had the right shape for one branch, the "must be array" /
 *   "must be object" type errors of the OTHER branches are wrong-shape noise:
 *   they are dropped when a deeper error exists below the same location.
 * A value of the wrong type everywhere (`ports: 12`) keeps its type errors.
 * @param errors The raw ajv errors.
 * @returns The errors without composition noise.
 */
function dropOneOfNoise(errors: any[]): any[] {
  const isParent = (error: any): boolean => error.keyword === 'oneOf' || error.keyword === 'anyOf';
  const parentPaths = new Set(errors.filter(isParent).map(error => String(error.instancePath || '')));
  return errors.filter(error => {
    const path = String(error.instancePath || '');
    const below = `${path}/`;
    if (isParent(error)) {
      return !errors.some(other => {
        const otherPath = String(other.instancePath || '');
        return !isParent(other) && (otherPath === path || otherPath.startsWith(below));
      });
    }
    if (error.keyword === 'type' && parentPaths.has(path)) {
      return !errors.some(other => !isParent(other) && String(other.instancePath || '').startsWith(below));
    }
    return true;
  });
}

/**
 * Drop the cascade of false unevaluatedProperties errors (see filterAjvErrors).
 * @param errors The errors, after composition noise was removed.
 * @returns The errors worth reporting.
 */
function dropUnevaluatedCascade(errors: any[]): any[] {
  return errors.filter((error, index) => {
    if (error.keyword !== 'unevaluatedProperties') {
      return true;
    }
    const path = `${error.instancePath || ''}/`;
    return !errors.some((other, otherIndex) =>
      otherIndex !== index && String(other.instancePath || '').startsWith(path));
  });
}

/**
 * Build a diagnostic message from an ajv error, appending the useful
 * parameters ajv leaves out of its short messages: the offending property
 * name for additionalProperties/unevaluatedProperties, the allowed values
 * for enum errors.
 * @param error The AJV validation error.
 * @returns A human-readable message.
 */
function describeAjvError(error: any): string {
  const base = error.message || error.keyword || 'schema validation failed';
  const extraProperty = extraPropertyOf(error);
  if (extraProperty !== undefined) {
    return `${base}: '${extraProperty}'`;
  }
  const allowedValues = error.params?.allowedValues;
  if (error.keyword === 'enum' && Array.isArray(allowedValues)) {
    return `${base} (${allowedValues.map((value: unknown) => JSON.stringify(value)).join(', ')})`;
  }
  return base;
}

/**
 * Map an ajv error onto the YAML node it should underline.
 *
 * - `required` / `additionalProperties` / `unevaluatedProperties` errors point
 *   at the missing or offending KEY, so the key name is appended to the path
 *   and (when available) the key node's own range is used.
 * - Other errors underline the node at error.instancePath, walking up to the
 *   closest existing ancestor if the node itself is not in the document.
 * @param document The document containing the YAML.
 * @param yamlDoc The parsed YAML document.
 * @param error The AJV validation error.
 * @returns The range to underline for the error.
 */
function rangeForError(document: vscode.TextDocument, yamlDoc: YAML.Document.Parsed, error: any): vscode.Range {
  const keys: Array<string | number> = (error.instancePath || '')
    .split('/')
    .filter(Boolean)
    .map((segment: string) => toKey(segment.replace(/~1/g, '/').replace(/~0/g, '~')));

  if (error.keyword === 'required' && error.params && error.params.missingProperty) {
    keys.push(toKey(error.params.missingProperty));
  }
  const extraProperty = extraPropertyOf(error);
  if (extraProperty !== undefined) {
    keys.push(toKey(extraProperty));
    // Prefer the precise range of the offending key node itself.
    const keyRange = keyRangeAt(document, yamlDoc, keys);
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
  // An empty value (`key:` with nothing after it) is a zero-width scalar:
  // underline its KEY instead, otherwise the range collapses to the
  // document start and the squiggle points at the wrong place entirely.
  if (node && Array.isArray(node.range) && node.range[0] === node.range[node.range.length - 1]) {
    const keyRange = keyRangeAt(document, yamlDoc, keys);
    if (keyRange) {
      return keyRange;
    }
  }
  return nodeRange(document, node) ?? new vscode.Range(0, 0, 0, 1);
}

/**
 * Range of the KEY node ending a key path, when the path resolves to a pair
 * of a mapping (used to underline the key rather than its value).
 * @param document The document containing the YAML.
 * @param yamlDoc The parsed YAML document.
 * @param keys The key path whose last segment names the key.
 * @returns The range of the key node, or null.
 */
function keyRangeAt(document: vscode.TextDocument, yamlDoc: YAML.Document.Parsed, keys: Array<string | number>): vscode.Range | null {
  const lastKey = keys[keys.length - 1];
  if (typeof lastKey !== 'string') {
    return null;
  }
  const parent = getNode(yamlDoc, keys.slice(0, -1));
  const pair = parent && parent.items
    ? parent.items.find((item: any) => item.key && String(item.key.value) === lastKey)
    : null;
  return pair && pair.key ? nodeRange(document, pair.key) : null;
}

/** 
 * Range of a YAML AST node, or null when the node has no source range. 
 * @param document The document containing the YAML.
 * @param node The YAML AST node.
 * @returns The range of the node or null.
 */
function nodeRange(document: vscode.TextDocument, node: any): vscode.Range | null {
  return node && Array.isArray(node.range)
    ? rangeFromOffsets(document, node.range[0], node.range[node.range.length - 1])
    : null;
}

/** 
 * Look up a node by key path in the YAML AST, returning null on any failure. 
 * @param yamlDoc The parsed YAML document.
 * @param keys The key path to the node.
 * @returns The node or null.
 */
function getNode(yamlDoc: YAML.Document.Parsed, keys: Array<string | number>): any {
  try {
    return yamlDoc.getIn(keys, true);
  } catch (error) {
    return null;
  }
}

/** 
 * Convert a JSON Pointer segment to a map key: numeric segments become array indices. 
 * @param segment The JSON Pointer segment to convert.
 * @returns The converted key.
 */
function toKey(segment: string): string | number {
  return /^\d+$/.test(segment) ? Number(segment) : segment;
}

/** 
 * Convert byte offsets into a Range, falling back to the document start. 
 * @param document The document containing the YAML.
 * @param start The starting offset.
 * @param end The ending offset.
 * @returns The range of the node or null.
 */
function rangeFromOffsets(document: vscode.TextDocument, start: unknown, end: unknown): vscode.Range {
  if (typeof start !== 'number' || typeof end !== 'number' || start >= end) {
    return new vscode.Range(0, 0, 0, 1);
  }
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

/** 
 * Build a diagnostic (error severity by default) stamped with this extension's source.
 * @param document The document containing the YAML.
 * @param range The range to underline.
 * @param message The message.
 * @param severity The severity (default Error).
 * @returns The diagnostic.
 */
function makeDiagnostic(
  document: vscode.TextDocument,
  range: vscode.Range,
  message: string,
  severity: vscode.DiagnosticSeverity = vscode.DiagnosticSeverity.Error
): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(range, message, severity);
  diagnostic.source = DIAGNOSTIC_SOURCE;
  return diagnostic;
}

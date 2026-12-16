/**
 * Schema validation of compose files: decide which documents to validate,
 * run YAML parsing + ajv schema validation, and report errors as
 * diagnostics. The compiled validator comes from ./schema.
 */
import * as vscode from 'vscode';
import * as YAML from 'yaml';
import { isNode } from 'yaml';
import type { Node } from 'yaml';
import type { ErrorObject } from 'ajv';

import { DIAGNOSTIC_SOURCE, MAX_ALIAS_COUNT, MAX_DIAGNOSTICS, isComposeFileName, isTooLarge } from '@src/lib/config';
import { getValidator } from '@src/schema';
import { describeAjvError, extraPropertyOf, filterAjvErrors } from '@src/lib/errors/ajvErrors';
import { getNode, keyRangeAt, nodeRange, pointerKeys, rangeFromOffsets } from '@src/lib/yamlAst';
import { getConfig } from '@src/lib/config';

import { getLogger } from '@src/lib/logger';
const logger = getLogger();

/** Jinja2 templates: highlighted, but not valid YAML, so never validated. */
export const TEMPLATE_SUFFIX = /\.j2$/i;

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
  const includeYml = getConfig<boolean>('includeYml', false) === true;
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
    logger.info(`${document.uri.fsPath}: skipped validation (Jinja template)`);
    diagnostics.delete(document.uri);
    return;
  }
  if (isTooLarge(document.getText())) {
    logger.info(`${document.uri.fsPath}: skipped validation (file larger than 2 MB)`);
    // Drop diagnostics from before the file grew: stale errors must not
    // linger once validation is skipped.
    diagnostics.delete(document.uri);
    return;
  }
  let result: vscode.Diagnostic[];
  try {
    result = validateText(document);
  } catch (error) {
    // An unexpected failure must neither escape into the VS Code event
    // dispatcher nor leave diagnostics from an older version of the text.
    const detail = error instanceof Error ? error.message : String(error);
    logger.error(`${document.uri.fsPath}: validation failed: ${detail}`);
    diagnostics.delete(document.uri);
    return;
  }
  logger.debug(`${document.uri.fsPath} [${document.languageId}, matched by ${reason}]: ${result.length} diagnostic(s)`);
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
  } catch (error) {
    return [
      makeDiagnostic(document, new vscode.Range(0, 0, 1, 0), `Invalid YAML: ${error instanceof Error ? error.message : String(error)}`)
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
  } catch (error) {
    // e.g. "Excessive alias count": report it instead of letting validation
    // die silently with stale diagnostics left on screen.
    return [makeDiagnostic(document, new vscode.Range(0, 0, 1, 0), `Cannot validate: ${error instanceof Error ? error.message : String(error)}`)];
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
  const enabled = getConfig<boolean>('warnObsoleteVersion', true);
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
    Pair(_key, pair) {
      const value = pair.value;
      return isNode(value) && value.tag === '!reset' ? YAML.visit.REMOVE : undefined;
    },
    Node(_key, node: Node) {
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
function rangeForError(document: vscode.TextDocument, yamlDoc: YAML.Document.Parsed, error: ErrorObject): vscode.Range {
  const keys = pointerKeys(error.instancePath || '');

  if (error.keyword === 'required' && error.params && error.params.missingProperty) {
    keys.push(error.params.missingProperty);
  }
  const extraProperty = extraPropertyOf(error);
  if (extraProperty !== undefined) {
    keys.push(extraProperty);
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

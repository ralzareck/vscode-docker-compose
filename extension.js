const fs = require('fs');
const https = require('https');
const vscode = require('vscode');
const { Ajv2020 } = require('ajv/dist/2020');
const YAML = require('yaml');
const { pathAtOffset, lookupSchemaPath, buildHoverText } = require('./hover');

const DIAGNOSTIC_SOURCE = 'docker-compose-syntax';
const SCHEMA_STATE_KEY = 'dockerComposeSyntax.customSchema';
const MAX_DIAGNOSTICS = 50;
const MAX_FILE_BYTES = 2000000;
const COMPOSE_FILENAME_PATTERN = /^(?:docker-)?compose[\w.-]*\.yaml(?:\.j2)?$/i;

let validator = null;
let diagnostics = null;
let outputChannel = null;
let schema = null;
const yamlDocCache = new Map();

function log(message) {
  if (outputChannel) {
    outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
  }
}

function activate(context) {
  diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
  context.subscriptions.push(diagnostics, outputChannel);

  loadValidator(context);
  log(`extension activated (schema: ${validator ? validator.version : 'NOT LOADED'})`);

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(validateDocument),
    vscode.workspace.onDidChangeTextDocument(event => {
      yamlDocCache.delete(documentCacheKey(event.document));
      validateDocument(event.document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      diagnostics.delete(document.uri);
      yamlDocCache.delete(documentCacheKey(document));
    }),
    vscode.commands.registerCommand('docker-compose-syntax.updateSchema', () => updateSchema(context)),
    vscode.commands.registerCommand('docker-compose-syntax.showOutput', () => outputChannel.show(true)),
    vscode.languages.registerHoverProvider(hoverSelector(), {
      provideHover: (document, position) => provideHover(document, position)
    })
  );

  vscode.workspace.textDocuments.forEach(validateDocument);
}

function deactivate() {}

function loadValidator(context) {
  let loadedSchema = null;
  const stored = context.globalState.get(SCHEMA_STATE_KEY);
  if (typeof stored === 'string') {
    try {
      loadedSchema = JSON.parse(stored);
    } catch (error) {
      loadedSchema = null;
    }
  }
  if (!loadedSchema) {
    try {
      loadedSchema = JSON.parse(fs.readFileSync(context.asAbsolutePath('schemas/compose-spec.json'), 'utf8'));
    } catch (error) {
      console.error(`[${DIAGNOSTIC_SOURCE}] cannot load bundled schema:`, error.message);
      log(`ERROR: cannot load bundled schema: ${error.message}`);
      validator = null;
      return;
    }
  }
  try {
    const ajv = new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true });
    validator = { validate: ajv.compile(loadedSchema), version: loadedSchema.$id || 'compose_spec.json' };
    schema = loadedSchema;
  } catch (error) {
    console.error(`[${DIAGNOSTIC_SOURCE}] cannot compile schema:`, error.message);
    log(`ERROR: cannot compile schema: ${error.message}`);
    validator = null;
  }
}

async function updateSchema(context) {
  const url = vscode.workspace
    .getConfiguration('dockerComposeSyntax')
    .get('schemaUrl', 'https://raw.githubusercontent.com/compose-spec/compose-spec/refs/heads/main/schema/compose-spec.json');

  let schema;
  try {
    schema = await fetchJson(url);
  } catch (error) {
    await vscode.window.showErrorMessage(`Docker Compose Syntax: could not fetch schema from ${url}: ${error.message}`);
    return;
  }

  try {
    new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true }).compile(schema);
  } catch (error) {
    await vscode.window.showErrorMessage(`Docker Compose Syntax: downloaded schema is not valid: ${error.message}`);
    return;
  }

  await context.globalState.update(SCHEMA_STATE_KEY, JSON.stringify(schema));
  loadValidator(context);
  revalidateAll();
  await vscode.window.showInformationMessage(`Docker Compose Syntax: schema updated (${validator.version})`);
}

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
      response.on('data', chunk => (body += chunk));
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

function isComposeDocument(document) {
  if (document.languageId === 'docker-compose') {
    return 'docker-compose language id';
  }
  const fileName = String(document.fileName || '').split(/[\\/]/).pop();
  if (COMPOSE_FILENAME_PATTERN.test(fileName)) {
    return `file name match (${fileName})`;
  }
  return null;
}

function validateDocument(document) {
  const reason = isComposeDocument(document);
  if (!reason) {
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

function revalidateAll() {
  vscode.workspace.textDocuments.forEach(validateDocument);
}

function validateText(document) {
  if (!validator) {
    return [];
  }
  let yamlDoc;
  try {
    yamlDoc = YAML.parseDocument(document.getText(), { keepSourceTokens: true });
  } catch (error) {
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
      result.push(makeDiagnostic(document, rangeForError(document, yamlDoc, error), error.message));
      if (result.length >= MAX_DIAGNOSTICS) {
        break;
      }
    }
  }
  return result;
}

function rangeForError(document, yamlDoc, error) {
  const keys = (error.instancePath || '')
    .split('/')
    .filter(Boolean)
    .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
    .map(toKey);

  if (error.keyword === 'required' && error.params && error.params.missingProperty) {
    keys.push(toKey(error.params.missingProperty));
  }
  const extraProperty =
    (error.params && error.params.additionalProperty) ||
    (error.params && error.params.unevaluatedProperty);
  if ((error.keyword === 'additionalProperties' || error.keyword === 'unevaluatedProperties') && extraProperty) {
    keys.push(toKey(extraProperty));
    const parent = getNode(yamlDoc, keys.slice(0, -1));
    const keyNode = parent && parent.items
      ? parent.items.find(item => item.key && String(item.key.value) === String(extraProperty))
      : null;
    if (keyNode && keyNode.key && Array.isArray(keyNode.key.range)) {
      return rangeFromOffsets(document, keyNode.key.range[0], keyNode.key.range[keyNode.key.range.length - 1]);
    }
  }

  let node = getNode(yamlDoc, keys);
  if (!node) {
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

function getNode(yamlDoc, keys) {
  try {
    return yamlDoc.getIn(keys, true);
  } catch (error) {
    return null;
  }
}

function toKey(segment) {
  return /^\d+$/.test(segment) ? Number(segment) : segment;
}

function rangeFromOffsets(document, start, end) {
  if (typeof start !== 'number' || typeof end !== 'number' || start >= end) {
    return new vscode.Range(0, 0, 0, 1);
  }
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function makeDiagnostic(document, range, message) {
  const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
  diagnostic.source = DIAGNOSTIC_SOURCE;
  return diagnostic;
}

function documentCacheKey(document) {
  return `${document.uri.toString()}#${document.version}`;
}

function getYamlDoc(document) {
  const key = documentCacheKey(document);
  if (yamlDocCache.has(key)) {
    return yamlDocCache.get(key);
  }
  let yamlDoc = null;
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

function hoverSelector() {
  return [
    { language: 'docker-compose' },
    { language: 'yaml', pattern: '**/compose*.yaml' },
    { language: 'yaml', pattern: '**/compose*.yaml.j2' },
    { language: 'yaml', pattern: '**/docker-compose*.yaml' },
    { language: 'yaml', pattern: '**/docker-compose*.yaml.j2' }
  ];
}

function provideHover(document, position) {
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
  const schemaNode = lookupSchemaPath(schema, segments);
  const text = buildHoverText(schemaNode, segments);
  if (!text) {
    return null;
  }
  const markdown = new vscode.MarkdownString(text);
  markdown.isTrusted = false;
  return new vscode.Hover(markdown);
}

module.exports = { activate, deactivate };
module.exports.analyzeText = validateText;
module.exports.isComposeDocument = isComposeDocument;
module.exports.provideHover = provideHover;

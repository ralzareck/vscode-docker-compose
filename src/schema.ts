/**
 * Schema management: build and cache the compiled ajv validator, and
 * implement the "Update Compose Schema" command.
 *
 * State lives in this module; other modules access it through getValidator()
 * and getSchema(). updateSchema() deliberately does not trigger
 * re-validation or show the success message itself — the command wiring in
 * extension.ts does that — so this module has no dependency on the
 * validation module.
 */
import * as fs from 'fs';
import * as https from 'https';
import * as vscode from 'vscode';
import { Ajv2020 } from 'ajv/dist/2020';
import { AJV_OPTIONS, DEFAULT_SCHEMA_URL, MAX_DOWNLOAD_BYTES, SCHEMA_STATE_KEY } from './tools/constants';
import { log } from './tools/logging';

/** Compiled ajv validator, or null if loading/compilation failed. */
interface Validator {
  validate: ReturnType<Ajv2020['compile']>;
  version: string;
}

let validator: Validator | null = null;
/** The currently active schema object (also used by the hover provider). */
let schema: Record<string, any> | null = null;

/** 
 * The compiled validator, or null when no schema is loaded.
 * @returns The compiled validator or null.
 */
export function getValidator(): Validator | null {
  return validator;
}

/** 
 * The currently active schema object, or null before a successful load.
 * @returns The active schema object or null.
 */
export function getSchema(): Record<string, any> | null {
  return schema;
}

/** 
 * Parse a JSON string, returning null on anything that is not valid JSON.
 * @param text The JSON string to parse.
 * @returns The parsed object or null.
 */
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
 * Compile a schema with Ajv2020, which also acts as a sanity check on the
 * schema itself. Returns null (and logs why) when it does not compile.
 * @param candidate The parsed schema.
 * @param label Where the schema comes from, for the log message.
 * @returns The compiled validator, or null.
 */
function compileSchema(candidate: Record<string, any>, label: string): Validator | null {
  try {
    return {
      validate: new Ajv2020(AJV_OPTIONS).compile(candidate),
      version: candidate.$id || 'compose_spec.json'
    };
  } catch (error: any) {
    log(`Cannot compile ${label} schema: ${error.message}`, 'ERROR');
    return null;
  }
}

/**
 * Read and parse the schema bundled with the extension.
 * @param context The extension context provided by VSCode.
 * @returns The parsed schema, or null when it cannot be read or parsed.
 */
function readBundledSchema(context: vscode.ExtensionContext): Record<string, any> | null {
  try {
    return parseSchemaJson(fs.readFileSync(context.asAbsolutePath('schemas/compose-spec.json'), 'utf8'));
  } catch (error: any) {
    log(`Cannot load bundled schema: ${error.message}`, 'ERROR');
    return null;
  }
}

/**
 * Build the schema validator: prefer a schema previously downloaded with the
 * "Update Compose Schema" command (cached in globalState), fall back to the
 * bundled schemas/compose-spec.json (only read when needed). A cached schema
 * that no longer compiles (e.g. after an ajv upgrade) is dropped from
 * globalState and the user is warned once, instead of being recompiled and
 * failing silently at every activation. When nothing compiles, both the
 * validator and the schema are cleared so hover and completion never use a
 * schema validation rejects.
 * @param context The extension context provided by VSCode.
 */
export function loadValidator(context: vscode.ExtensionContext): void {
  const cached = parseSchemaJson(context.globalState.get<string>(SCHEMA_STATE_KEY));
  if (cached) {
    const compiled = compileSchema(cached, 'cached');
    if (compiled) {
      validator = compiled;
      schema = cached;
      return;
    }
    void context.globalState.update(SCHEMA_STATE_KEY, undefined);
    void vscode.window.showWarningMessage(
      'Docker Compose Syntax: the downloaded schema no longer compiles and was discarded; using the bundled schema.'
    );
  }

  const bundled = readBundledSchema(context);
  validator = bundled ? compileSchema(bundled, 'bundled') : null;
  schema = validator ? bundled : null;
}

/**
 * "Update Compose Schema" command: fetch the schema from the configured URL
 * and verify it compiles before replacing the working copy, then persist it
 * in globalState and activate it. Returns the version of the newly loaded
 * schema, or null when the download or compilation failed (the user is
 * shown an error message in that case).
 * @param context The extension context provided by VSCode.
 * @returns The version of the newly loaded schema, or null on failure.
 */
export async function updateSchema(context: vscode.ExtensionContext): Promise<string | null> {
  const url: string = vscode.workspace
    .getConfiguration('dockerComposeSyntax')
    .get('schemaUrl', DEFAULT_SCHEMA_URL);

  let downloaded: Record<string, any>;
  try {
    downloaded = await fetchJson(url);
  } catch (error: any) {
    await vscode.window.showErrorMessage(`Docker Compose Syntax: could not fetch schema from ${url}: ${error.message}`);
    return null;
  }

  // Compiled once: the result becomes the active validator directly.
  const compiled = compileSchema(downloaded, 'downloaded');
  if (!compiled) {
    await vscode.window.showErrorMessage('Docker Compose Syntax: downloaded schema is not valid (see the output log).');
    return null;
  }

  await context.globalState.update(SCHEMA_STATE_KEY, JSON.stringify(downloaded));
  validator = compiled;
  schema = downloaded;
  return compiled.version;
}

/** 
 * Minimal HTTPS GET returning the parsed JSON body, following up to 3 redirects. 
 * @param url The URL to fetch.
 * @param redirects The number of redirects remaining to follow (default 3).
 * @returns A promise resolving to the parsed JSON body.
 */
function fetchJson(url: string, redirects: number = 3): Promise<Record<string, any>> {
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
      // Abort once the body exceeds the download cap, so a misconfigured or
      // hostile URL cannot exhaust memory.
      let received = 0;
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        received += Buffer.byteLength(chunk);
        if (received > MAX_DOWNLOAD_BYTES) {
          request.destroy(new Error(`response larger than ${MAX_DOWNLOAD_BYTES} bytes`));
          return;
        }
        body += chunk;
      });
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

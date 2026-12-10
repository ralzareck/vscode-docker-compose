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
import * as http from 'http';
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
  // No text at all (e.g. nothing cached because "Update Compose Schema" was
  // never run) is the normal case, not worth a warning.
  if (typeof text !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    log('Schema text parsed as JSON', 'DEBUG');
    return parsed;
  } catch {
    log('Schema text is not valid JSON', 'WARN');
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
    const compiled: Validator = {
      validate: new Ajv2020(AJV_OPTIONS).compile(candidate),
      version: candidate.$id || 'compose_spec.json'
    };
    log(`Compiled ${label} schema (${compiled.version})`, 'DEBUG');
    return compiled;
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
 * bundled schemas/compose-spec.json (only read when needed).
 *
 * A cached schema that no longer compiles (e.g. after an ajv upgrade) is
 * dropped from globalState and the user is warned once, instead of being
 * recompiled and failing silently at every activation.
 *
 * When nothing compiles, both the validator and the schema are cleared so
 * hover and completion never use a schema validation rejects.
 * @param context The extension context provided by VSCode.
 */
export function loadValidator(context: vscode.ExtensionContext): void {
  // Parse the schema given by the context SCHEMA_STATE_KEY
  const cached = parseSchemaJson(context.globalState.get<string>(SCHEMA_STATE_KEY));
  if (cached) {
    const compiled = compileSchema(cached, 'cached');
    if (compiled) {
      validator = compiled;
      schema = cached;
      log('Using the downloaded (cached) schema', 'INFO');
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
  if (validator) {
    log('Using the bundled schema', 'INFO');
  } else {
    log('No usable schema: validation, hover and completion are disabled', 'ERROR');
  }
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
    // A failing download can take ~30 s (timeout, one retry): show progress,
    // and let the user cancel it instead of waiting it out.
    downloaded = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Docker Compose Syntax: downloading the Compose schema…',
        cancellable: true
      },
      (_progress, token) => fetchJson(url, token)
    );
    log(`Schema downloaded from ${url}`, 'INFO');
  } catch (error: any) {
    if (error.code === CANCELLED_CODE) {
      log(`Schema download from ${url} cancelled`, 'INFO');
      await vscode.window.showInformationMessage('Docker Compose Syntax: schema download cancelled. Validation keeps using the current schema.');
      return null;
    }
    const code = error.code ? ` [${error.code}]` : '';
    log(`Schema download from ${url} failed: ${error.message}${code}`, 'ERROR');
    // Parser-level errors ("Parse Error", HPE_* codes) typically mean a
    // proxy, VPN or TLS-inspecting antivirus intercepted the connection —
    // a failure mode of the VS Code extension host's patched http stack,
    // not something the URL itself fixes. Say so, and make clear that
    // validation continues with the bundled schema.
    const proxyHint = isTransportError(error)
      ? ' This usually means a proxy, VPN or antivirus is intercepting the connection.'
      : '';
    await vscode.window.showErrorMessage(
      `Docker Compose Syntax: could not fetch schema from ${url}: ${error.message}.${proxyHint} Validation keeps using the bundled schema.`
    );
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

/** Error code carried by the error raised when the user cancels a download. */
const CANCELLED_CODE = 'CANCELLED';

/**
 * The error raised when the download is cancelled from the progress
 * notification. The code distinguishes cancellation from genuine failures:
 * it must never be retried, and updateSchema reports it as information,
 * not as an error.
 * @returns The cancellation error.
 */
function cancelledError(): Error {
  return Object.assign(new Error('schema download cancelled'), { code: CANCELLED_CODE });
}

/**
 * True for errors that describe a broken connection or an unparseable HTTP
 * response (as opposed to a definitive answer like "HTTP 404" or invalid
 * JSON): these are worth retrying once, and typically point at a proxy,
 * VPN or TLS-inspecting antivirus on the user's machine.
 * @param error The error to classify.
 * @returns True when the error describes a transport-level failure.
 */
function isTransportError(error: any): boolean {
  const code: string = error.code || '';
  if (/^HPE_|^E(CONNRESET|TIMEDOUT|CONNREFUSED|AI_AGAIN|PIPE)/.test(code)) {
    return true;
  }
  // Node surfaces HTTP-parser failures as `Parse Error: <reason>`; in the
  // VS Code extension host (whose http stack is patched by @vscode/proxy-agent)
  // these commonly appear as "Parse Error: JS Exception". Timeouts carry the
  // ETIMEDOUT code (see fetchJsonOnce) and are matched above.
  return /^Parse Error/.test(String(error.message));
}

/**
 * Fetch a JSON document, following up to 3 redirects and retrying once on
 * transport-level failures (reset connections, unparseable responses).
 * The retry only helps with transient failures: a proxy or antivirus that
 * mangles every response will fail the same way twice. The main value for
 * those users is the explanatory error message built by updateSchema().
 * Cancellation (from the progress notification) aborts the in-flight request
 * and is never retried.
 * @param url The URL to fetch (http or https).
 * @param token Optional cancellation token (from the progress notification).
 * @returns A promise resolving to the parsed JSON body.
 */
export async function fetchJson(url: string, token?: vscode.CancellationToken): Promise<Record<string, any>> {
  try {
    return await fetchJsonOnce(url, 3, token);
  } catch (error: any) {
    if (error.code === CANCELLED_CODE || !isTransportError(error)) {
      throw error;
    }
    log(`Schema download failed (${error.message}), retrying once`, 'WARN');
    await new Promise(resolve => setTimeout(resolve, 500));
    return fetchJsonOnce(url, 3, token);
  }
}

/**
 * Host names that count as "the local machine" for plain-HTTP downloads.
 * This list is DELIBERATELY minimal and must keep failing closed: only these
 * three exact spellings are accepted, so every other loopback spelling is
 * refused by design (e.g. 127.0.0.2 through 127.255.255.255, `localhost.`
 * with its trailing dot, or IPv6-mapped forms) — do NOT "fix" this by
 * widening it into a prefix/regex match, an allow-list must be an allow-list.
 */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Decide whether the schema may be downloaded from `target`. The schema is
 * compiled by ajv, so it must not be tampered with in transit: https is
 * always allowed, plain http only for the local machine (a local mirror or
 * the test server), and a redirect may never leave https.
 * @param target The URL about to be requested.
 * @param from The URL that redirected to `target`, if any.
 * @returns An error message when the URL is refused, or null.
 */
export function urlPolicyError(target: URL, from?: URL): string | null {
  if (from && from.protocol === 'https:' && target.protocol !== 'https:') {
    return `refusing redirect from https to ${target.protocol} (${target.toString()})`;
  }
  if (target.protocol === 'https:') {
    return null;
  }
  if (target.protocol === 'http:' && LOOPBACK_HOSTS.includes(target.hostname)) {
    return null;
  }
  return `refusing to download the schema over ${target.protocol} from ${target.host}: use https`;
}

/**
 * Minimal GET returning the parsed JSON body. Uses the protocol the URL
 * specifies (a local `http://` mirror works; `https.get` against a plain-HTTP
 * server fails the TLS handshake with a confusing parser error). Every URL,
 * including redirect targets, goes through urlPolicyError() first.
 * @param url The URL to fetch.
 * @param redirects The number of redirects remaining to follow.
 * @param token Optional cancellation token; destroying the request aborts it.
 * @returns A promise resolving to the parsed JSON body.
 */
function fetchJsonOnce(url: string, redirects: number, token?: vscode.CancellationToken): Promise<Record<string, any>> {
  return new Promise((rawResolve, rawReject) => {
    if (token?.isCancellationRequested) {
      rawReject(cancelledError());
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      rawReject(new Error(`invalid URL '${url}'`));
      return;
    }
    const refused = urlPolicyError(parsedUrl);
    if (refused) {
      rawReject(new Error(refused));
      return;
    }
    const transport = parsedUrl.protocol === 'http:' ? http : https;
    const request = transport.get(url, { headers: { Accept: 'application/json' } }, response => {
      if (response.statusCode! >= 300 && response.statusCode! < 400 && response.headers.location && redirects > 0) {
        response.resume();
        // A malformed Location header must not become a parser-level
        // "Parse Error" — turn it into an explicit, understandable error.
        let targetUrl: URL;
        try {
          targetUrl = new URL(response.headers.location, url);
        } catch {
          reject(new Error(`redirect to invalid URL '${response.headers.location}'`));
          request.destroy();
          return;
        }
        // Never follow a redirect from https to a weaker protocol: the
        // schema is compiled as trusted code, so it must not travel in clear.
        const downgrade = urlPolicyError(targetUrl, parsedUrl);
        if (downgrade) {
          reject(new Error(downgrade));
          request.destroy();
          return;
        }
        resolve(fetchJsonOnce(targetUrl.toString(), redirects - 1, token));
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
    // Abort the in-flight request (and skip the retry) when the user cancels
    // the progress notification. The subscription is disposed on settle so a
    // completed request does not keep listening on the token.
    const cancelSubscription = token?.onCancellationRequested(() => request.destroy(cancelledError()));
    const resolve = (value: Record<string, any>): void => {
      cancelSubscription?.dispose();
      rawResolve(value);
    };
    const reject = (error: any): void => {
      cancelSubscription?.dispose();
      rawReject(error);
    };
    request.on('error', reject);
    request.setTimeout(15000, () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  });
}

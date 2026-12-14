/**
 * Downloading a JSON document over HTTP(S) with a strict URL policy:
 * https always, plain http only for the local machine, no downgrades out of
 * https on redirects. Transport-level failures are retried once by fetchJson;
 * user cancellation aborts the in-flight request and is never retried.
 */
import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';
import { MAX_DOWNLOAD_BYTES } from '@src/lib/constants';
import { SchemaRoot } from '@src/lib/schemaLookup';
import { log } from './logging';

/** Error code carried by the error raised when the user cancels a download. */
export const CANCELLED_CODE = 'CANCELLED';

/**
 * The error raised when the download is cancelled from the progress
 * notification. The code distinguishes cancellation from genuine failures:
 * it must never be retried, and updateSchema reports it as information,
 * not as an error.
 * @returns The cancellation error.
 */
export function cancelledError(): Error {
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
export function isTransportError(error: unknown): boolean {
  const code: string = (error as NodeJS.ErrnoException).code || '';
  if (/^HPE_|^E(CONNRESET|TIMEDOUT|CONNREFUSED|AI_AGAIN|PIPE)/.test(code)) {
    return true;
  }
  // Node surfaces HTTP-parser failures as `Parse Error: <reason>`; in the
  // VS Code extension host (whose http stack is patched by @vscode/proxy-agent)
  // these commonly appear as "Parse Error: JS Exception". Timeouts carry the
  // ETIMEDOUT code (see fetchJsonOnce) and are matched above.
  return /^Parse Error/.test(String((error as Error).message));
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
export async function fetchJson(url: string, token?: vscode.CancellationToken): Promise<SchemaRoot> {
  try {
    return await fetchJsonOnce(url, 3, token);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === CANCELLED_CODE || !isTransportError(error)) {
      throw error;
    }
    log(`Schema download failed (${error instanceof Error ? error.message : String(error)}), retrying once`, 'WARN');
    await new Promise(resolve => setTimeout(resolve, 500));
    return fetchJsonOnce(url, 3, token);
  }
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
function fetchJsonOnce(url: string, redirects: number, token?: vscode.CancellationToken): Promise<SchemaRoot> {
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
          resolve(JSON.parse(body) as SchemaRoot);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    // Abort the in-flight request (and skip the retry) when the user cancels
    // the progress notification. The subscription is disposed on settle so a
    // completed request does not keep listening on the token.
    const cancelSubscription = token?.onCancellationRequested(() => request.destroy(cancelledError()));
    const resolve = (value: SchemaRoot | Promise<SchemaRoot>): void => {
      cancelSubscription?.dispose();
      rawResolve(value);
    };
    const reject = (error: Error): void => {
      cancelSubscription?.dispose();
      rawReject(error);
    };
    request.on('error', reject);
    request.setTimeout(15000, () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  });
}

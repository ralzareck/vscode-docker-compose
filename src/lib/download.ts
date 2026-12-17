/**
 * Downloading a JSON document over HTTP(S) with a strict URL policy:
 * https always, plain http only for the local machine, no downgrades out of
 * https on redirects. Transport-level failures are retried once by fetchJson;
 * user cancellation aborts the in-flight request and is never retried.
 */
import * as http from "http";
import * as https from "https";
import * as vscode from "vscode";
import { MAX_DOWNLOAD_BYTES } from "@src/lib/constants";
import {
  getDownloadError,
  cancelledError,
  urlPolicyError,
  DownloadErrorCodes,
  DownloadError,
} from "@src/lib/errors/downloadErrors";
import { SchemaRoot } from "@src/lib/schemaLookup";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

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
export async function fetchJson(
  url: string,
  token?: vscode.CancellationToken,
): Promise<SchemaRoot> {
  try {
    return await downloadJson(url, 3, token);
  } catch (error) {
    if (error instanceof Error) {
      if (getDownloadError(error) !== DownloadErrorCodes.TRANSPORT) {
        throw error;
      }
      logger.warn(`Schema download failed (${error.message}), retrying once.`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return downloadJson(url, 3, token);
    }
    logger.warn(`Schema download failed (${String(error)}).`);
    throw error;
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
function downloadJson(
  url: string,
  redirects: number,
  token?: vscode.CancellationToken,
): Promise<SchemaRoot> {
  return new Promise((rawResolve, rawReject) => {
    if (token?.isCancellationRequested) {
      rawReject(cancelledError());
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      rawReject(
        new DownloadError(`invalid URL '${url}'`, DownloadErrorCodes.INVALID),
      );
      return;
    }
    const refused = urlPolicyError(parsedUrl);
    if (refused) {
      rawReject(refused);
      return;
    }
    const transport = parsedUrl.protocol === "http:" ? http : https;
    const request = transport.get(
      url,
      { headers: { Accept: "application/json" } },
      (response) => {
        if (
          response.statusCode &&
          response.statusCode >= 300 &&
          response.statusCode < 400 &&
          response.headers.location &&
          redirects > 0
        ) {
          response.resume();
          // A malformed Location header must not become a parser-level
          // "Parse Error" — turn it into an explicit, understandable error.
          let targetUrl: URL;
          try {
            targetUrl = new URL(response.headers.location, url);
          } catch {
            reject(
              new DownloadError(
                `redirect to invalid URL '${response.headers.location}'`,
                DownloadErrorCodes.REDIRECT,
              ),
            );
            request.destroy();
            return;
          }
          // Never follow a redirect from https to a weaker protocol: the
          // schema is compiled as trusted code, so it must not travel in clear.
          const downgrade = urlPolicyError(targetUrl, parsedUrl);
          if (downgrade) {
            reject(downgrade);
            request.destroy();
            return;
          }
          resolve(downloadJson(targetUrl.toString(), redirects - 1, token));
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          reject(
            new DownloadError(
              `HTTP ${response.statusCode}`,
              DownloadErrorCodes.RESPONSE,
            ),
          );
          return;
        }
        // Abort once the body exceeds the download cap, so a misconfigured or
        // hostile URL cannot exhaust memory.
        let received = 0;
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          received += Buffer.byteLength(chunk);
          if (received > MAX_DOWNLOAD_BYTES) {
            request.destroy(
              new DownloadError(
                `response larger than ${MAX_DOWNLOAD_BYTES} bytes`,
                DownloadErrorCodes.SIZE,
              ),
            );
            return;
          }
          body += chunk;
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(body) as SchemaRoot);
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
    );
    // Abort the in-flight request (and skip the retry) when the user cancels
    // the progress notification. The subscription is disposed on settle so a
    // completed request does not keep listening on the token.
    const cancelSubscription = token?.onCancellationRequested(() =>
      request.destroy(cancelledError()),
    );
    const resolve = (value: SchemaRoot | Promise<SchemaRoot>): void => {
      cancelSubscription?.dispose();
      rawResolve(value);
    };
    const reject = (error: Error): void => {
      cancelSubscription?.dispose();
      rawReject(error);
    };
    request.on("error", reject);
    request.setTimeout(15000, () =>
      request.destroy(new DownloadError("timeout", "ETIMEDOUT")),
    );
  });
}

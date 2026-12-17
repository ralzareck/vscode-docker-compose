/**
 * Downloading a JSON document over HTTP(S) with a strict URL policy:
 * https always, plain http only for the local machine, no downgrades out of
 * https on redirects. Transport-level failures are retried once by fetchJson;
 * user cancellation aborts the in-flight request and is never retried.
 */

/**
 * Host names that count as "the local machine" for plain-HTTP downloads.
 * This list is DELIBERATELY minimal and must keep failing closed: only these
 * three exact spellings are accepted, so every other loopback spelling is
 * refused by design (e.g. 127.0.0.2 through 127.255.255.255, `localhost.`
 * with its trailing dot, or IPv6-mapped forms) — do NOT "fix" this by
 * widening it into a prefix/regex match, an allow-list must be an allow-list.
 */
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Enumeration of error codes that are used by the downloader.
 */
export enum DownloadErrorCodes {
  /** Error code carried by the error raised when the user cancels a download. */
  CANCELLED = "CANCELLED",
  /** Error code carried by the error raised when the URL is invalid. */
  INVALID = "INVALID",
  /** Error code carried by the error raised when the Redirection URL is invalid. */
  REDIRECT = "REDIRECT",
  /** Error code carried by the error raised when the download policy is not respected. */
  POLICY = "POLICY",
  /** Error code carried by the error raised when the response code is not valid. */
  RESPONSE = "RESPONSE",
  /** Error code carried by the error raised when the file is too large */
  SIZE = "SIZE",
  /** Error code carried by the error raised when a connexion is broken by a proxy or VPN. */
  TRANSPORT = "TRANSPORT",
  /** Other error codes. */
  OTHER = "OTHER",
}

/**
 * Download error. Extends the basic Error by adding a code
 * which value represents the error encountered.
 */
export class DownloadError extends Error {
  code: string;
  constructor(message: string, code: string = DownloadErrorCodes.OTHER) {
    super(message);
    this.name = "DownloadError"; // Set the error name
    Object.setPrototypeOf(this, DownloadError.prototype); // Maintain prototype chain
    this.code = code;
  }
}

/**
 * The error raised when the download is cancelled from the progress
 * notification. The code distinguishes cancellation from genuine failures:
 * it must never be retried, and updateSchema reports it as information,
 * not as an error.
 * @returns The cancellation error.
 */
export function cancelledError(): Error {
  return new DownloadError(
    "schema download cancelled",
    DownloadErrorCodes.CANCELLED,
  );
}

/**
 * Decide whether the schema may be downloaded from `target`. The schema is
 * compiled by ajv, so it must not be tampered with in transit: https is
 * always allowed, plain http only for the local machine (a local mirror or
 * the test server), and a redirect may never leave https.
 * @param target The URL about to be requested.
 * @param from The URL that redirected to `target`, if any.
 * @returns An error message when the URL is refused, or null.
 */
export function urlPolicyError(target: URL, from?: URL): DownloadError | null {
  if (from && from.protocol === "https:" && target.protocol !== "https:") {
    return new DownloadError(
      `refusing redirect from https to ${target.protocol} (${target.toString()})`,
      DownloadErrorCodes.POLICY,
    );
  }
  if (target.protocol === "https:") {
    return null;
  }
  if (target.protocol === "http:" && LOOPBACK_HOSTS.includes(target.hostname)) {
    return null;
  }
  return new DownloadError(
    `refusing to download the schema over ${target.protocol} from ${target.host}: use https`,
    DownloadErrorCodes.POLICY,
  );
}

/**
 * This function identifies the type of errors that can be encountered during
 * a download and that should be handled.
 *
 * This concernes only errors that describe a broken connection or an unparseable
 * HTTP response (as opposed to a definitive answer like "HTTP 404" or invalid JSON):
 * these are worth retrying once, and typically point at a proxy, VPN or
 * TLS-inspecting antivirus on the user's machine.
 * @param error The error to classify.
 * @returns A diagnostic of the error (type, message & code).
 */
export function getDownloadError(error: Error): DownloadErrorCodes {
  // const code: string = (error as NodeJS.ErrnoException).code || '';
  const code: string = error instanceof DownloadError ? error.code : "";
  if (Object.values(DownloadErrorCodes).includes(code as DownloadErrorCodes)) {
    return code as DownloadErrorCodes;
  } else if (
    /^HPE_|^E(CONNRESET|TIMEDOUT|CONNREFUSED|AI_AGAIN|PIPE)/.test(code) ||
    /^Parse Error/.test(String(error.message))
  ) {
    // Node surfaces HTTP-parser failures as `Parse Error: <reason>`; in the
    // VS Code extension host (whose http stack is patched by @vscode/proxy-agent)
    // these commonly appear as "Parse Error: JS Exception". Timeouts carry the
    // ETIMEDOUT code (see downloadJson) and are matched above.
    return DownloadErrorCodes.TRANSPORT;
  }
  return DownloadErrorCodes.OTHER;
}

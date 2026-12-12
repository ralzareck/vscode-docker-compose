/**
 * Tests for the schema download (src/tools/download.ts): fetchJson against
 * local HTTP servers — success, redirects, definitive HTTP errors,
 * unparseable responses (the "Parse Error" class seen behind proxies/VPN),
 * non-JSON bodies, URL-policy refusals and cancellation — plus the
 * urlPolicyError() unit checks. Split out of extension.test, which keeps the
 * validation/document-recognition coverage. Run with `npm test`.
 */
import * as path from 'path';
import { check, start, finish } from './support';
import { installVscodeStub } from './stub';

const SUITE = 'download.test';
const repo = path.join(__dirname, '..', '..');

// download.ts takes vscode.CancellationToken parameters and pulls in
// ./logging, which reads the vscode configuration: a minimal vscode stub must
// be installed BEFORE the module is loaded.
installVscodeStub({ workspace: { getConfiguration: () => ({ get: () => 'INFO' }) } });

/**
 * Run the suite: exercise the download paths against local HTTP servers.
 * Each check() prints a PASS/FAIL line and counts failures for the final exit.
 */
async function suiteTest(): Promise<void> {
  start(SUITE);

  const { fetchJson, urlPolicyError } = require(path.join(repo, 'dist', 'tools', 'download.js')) as {
    fetchJson: (url: string, token?: unknown) => Promise<Record<string, unknown>>;
    urlPolicyError: (target: URL, from?: URL) => string | null;
  };
  const http = require('http');

  const requests: string[] = [];
  const server = http.createServer((req: any, res: any) => {
    requests.push(req.url);
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/schema.json' });
      res.end();
    } else if (req.url === '/missing') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    } else if (req.url === '/garbage') {
      // Raw invalid HTTP on the socket: not even a status line.
      res.socket.write('this is not HTTP\r\n\r\n');
      res.socket.end();
    } else if (req.url === '/notjson') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>not json</html>');
    } else if (req.url === '/bad-redirect') {
      res.writeHead(302, { location: 'http://[::1:broken' });
      res.end();
    } else if (req.url === '/remote-redirect') {
      // End-to-end policy check: an https origin is not needed to exercise the
      // redirect branch — a plain-HTTP (loopback, therefore allowed) origin
      // redirecting to a REMOTE http URL must be refused with the same
      // "use https" policy error. The https -> http downgrade case itself
      // needs a TLS test server, so it stays covered at the urlPolicyError()
      // unit level below.
      res.writeHead(302, { location: 'http://example.com/schema.json' });
      res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"$id":"https://example.test/schema.json"}');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const okFetched = await fetchJson(`${base}/schema.json`);
  check('fetchJson: parses a JSON body', okFetched.$id === 'https://example.test/schema.json', JSON.stringify(okFetched));

  const redirected = await fetchJson(`${base}/redirect`);
  check('fetchJson: follows redirects', redirected.$id === 'https://example.test/schema.json');

  const notFound: any = await fetchJson(`${base}/missing`).then(() => null, (e: any) => e);
  check('fetchJson: HTTP 404 -> definitive error, no retry',
    notFound?.message === 'HTTP 404' && requests.filter((u: string) => u === '/missing').length === 1, notFound?.message);

  const garbage: any = await fetchJson(`${base}/garbage`).then(() => null, (e: any) => e);
  const garbageAttempts = requests.filter((u: string) => u === '/garbage').length;
  check('fetchJson: unparseable response -> Parse Error, retried once then fails',
    /^Parse Error/.test(String(garbage?.message)) && garbageAttempts === 2, `${garbage?.message} after ${garbageAttempts} attempt(s)`);

  const notJson: any = await fetchJson(`${base}/notjson`).then(() => null, (e: any) => e);
  check('fetchJson: non-JSON body -> SyntaxError (definitive, no retry)',
    notJson instanceof SyntaxError && requests.filter((u: string) => u === '/notjson').length === 1, String(notJson?.message));

  const badRedirect: any = await fetchJson(`${base}/bad-redirect`).then(() => null, (e: any) => e);
  check('fetchJson: malformed redirect Location -> explicit error (not a Parse Error)',
    /invalid URL/.test(String(badRedirect?.message)), String(badRedirect?.message));

  const remoteRedirect: any = await fetchJson(`${base}/remote-redirect`).then(() => null, (e: any) => e);
  const remoteRedirectAttempts = requests.filter((u: string) => u === '/remote-redirect').length;
  check('fetchJson: redirect to a remote http URL refused (no retry, target never contacted)',
    /use https/.test(String(remoteRedirect?.message)) && remoteRedirectAttempts === 1,
    `${remoteRedirect?.message} after ${remoteRedirectAttempts} request(s)`);

  await new Promise<void>(resolve => server.close(() => resolve()));

  // --- Download URL policy: the schema is compiled as trusted code, so it
  // must not travel in clear (except from the local machine) and a redirect
  // may never leave https.
  check('urlPolicy: https allowed', urlPolicyError(new URL('https://raw.githubusercontent.com/x.json')) === null);
  check('urlPolicy: http to localhost / 127.0.0.1 / [::1] allowed',
    ['http://localhost:8080/x.json', 'http://127.0.0.1/x.json', 'http://[::1]:9000/x.json'].every(u => urlPolicyError(new URL(u)) === null));
  check('urlPolicy: http to a remote host refused', /use https/.test(String(urlPolicyError(new URL('http://example.com/x.json')))));
  check('urlPolicy: other protocols refused', urlPolicyError(new URL('ftp://example.com/x.json')) !== null);
  check('urlPolicy: https -> http redirect refused, even to localhost',
    /refusing redirect from https/.test(String(urlPolicyError(new URL('http://localhost/x.json'), new URL('https://example.com/x.json')))));
  check('urlPolicy: http (local) -> https redirect allowed',
  urlPolicyError(new URL('https://example.com/x.json'), new URL('http://localhost/x.json')) === null);

  const remoteHttp: any = await fetchJson('http://example.com/schema.json').then(() => null, (e: any) => e);
  check('fetchJson: remote http URL refused before any request (no retry)', /use https/.test(String(remoteHttp?.message)), String(remoteHttp?.message));

  // --- Download cancellation: updateSchema() hands fetchJson the progress
  // notification's token; the in-flight request must abort and never retry.
  const fakeToken = (cancelAfterMs?: number): any => {
    const token: any = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        if (cancelAfterMs !== undefined) {
          setTimeout(() => { token.isCancellationRequested = true; fn(); }, cancelAfterMs);
        }
        return { dispose(): void { /* not observed by the stand-in */ } };
      }
    };
    return token;
  };
  const cancelRequests: string[] = [];
  const cancelServer = http.createServer((req: any, res: any) => {
    cancelRequests.push(req.url);
    // Trickle the body: headers immediately, end only after a cancellation
    // (50 ms) could plausibly have fired.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
    setTimeout(() => res.end('"done"}'), 300);
  });
  await new Promise<void>(resolve => cancelServer.listen(0, '127.0.0.1', resolve));
  const cancelBase = `http://127.0.0.1:${cancelServer.address().port}`;

  const preCancelled = fakeToken();
  preCancelled.isCancellationRequested = true;
  const preErr: any = await fetchJson(`${cancelBase}/x`, preCancelled).then(() => null, (e: any) => e);
  check('fetchJson: pre-cancelled token -> rejected before any request',
    /cancelled/i.test(String(preErr?.message)) && cancelRequests.length === 0, `${preErr?.message} (requests: ${cancelRequests.length})`);

  const midErr: any = await fetchJson(`${cancelBase}/x`, fakeToken(50)).then(() => null, (e: any) => e);
  check('fetchJson: mid-flight cancellation -> request aborted, no retry',
    /cancelled/i.test(String(midErr?.message)) && cancelRequests.length === 1, `${midErr?.message} (requests: ${cancelRequests.length})`);

  const live = await fetchJson(`${cancelBase}/x`, fakeToken());
  check('fetchJson: non-cancelled token -> normal fetch', live.partial === 'done', JSON.stringify(live));

  await new Promise<void>(resolve => cancelServer.close(() => resolve()));

  finish(SUITE);
}

suiteTest();

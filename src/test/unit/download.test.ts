/**
 * Tests for the schema download (src/lib/download.ts): fetchJson against
 * local HTTP servers — success, redirects, definitive HTTP errors,
 * unparseable responses (the "Parse Error" class seen behind proxies/VPN),
 * non-JSON bodies, URL-policy refusals and cancellation — plus the
 * urlPolicyError() unit checks. Split out of extension.test, which keeps the
 * validation/document-recognition coverage. Run with `npm test`.
 */
import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';

import { fetchJson, urlPolicyError } from '@src/lib/download';

// download.ts takes vscode.CancellationToken parameters and pulls in
// ./logging, which reads the vscode configuration: a minimal vscode stub must
// be installed BEFORE the module is loaded.
vi.mock('vscode', () => ({
  workspace: { getConfiguration: () => ({ get: () => 'INFO' }) },
}));

import * as http from 'http';
import { AddressInfo } from 'net';
import type { CancellationToken } from 'vscode';

/** Resolve to the rejection reason of a promise (null when it resolves). */
const errorOf = (promise: Promise<unknown>): Promise<Error | null> =>
  promise.then(() => null, error => error as Error);

describe('Test fetchJson', () => {

  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/schema.json' });
      res.end();
    } else if (req.url === '/missing') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    } else if (req.url === '/garbage') {
      // Raw invalid HTTP on the socket: not even a status line.
      res.socket?.write('this is not HTTP\r\n\r\n');
      res.socket?.end();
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

  let base: string = '';
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test('fetchJson: parses a JSON body', async () => {
    const okFetched = await fetchJson(`${base}/schema.json`);
    expect(okFetched.$id).toBe('https://example.test/schema.json');
  });

  test('fetchJson: follows redirects', async () => {
    const redirected = await fetchJson(`${base}/redirect`);
    expect(redirected.$id).toBe('https://example.test/schema.json');
  });

  test('fetchJson: HTTP 404 -> definitive error, no retry', async () => {
    const notFound = await errorOf(fetchJson(`${base}/missing`));
    expect(notFound?.message).toBe('HTTP 404');
    expect(requests.filter(u => u === '/missing')).toHaveLength(1);
  });

  test('fetchJson: unparseable response -> Parse Error, retried once then fails', async () => {
    const garbage = await errorOf(fetchJson(`${base}/garbage`));
    const garbageAttempts = requests.filter(u => u === '/garbage').length;
    expect(garbage?.message).toMatch(/^Parse Error/);
    expect(garbageAttempts).toBe(2);
  });

  test('fetchJson: non-JSON body -> SyntaxError (definitive, no retry)', async () => {
    const notJson = await errorOf(fetchJson(`${base}/notjson`));
    expect(notJson).toBeInstanceOf(SyntaxError);
    expect(requests.filter(u => u === '/notjson')).toHaveLength(1);
  });

  test('fetchJson: malformed redirect Location -> explicit error (not a Parse Error)', async () => {
    const badRedirect = await errorOf(fetchJson(`${base}/bad-redirect`));
    expect(String(badRedirect?.message)).toMatch(/invalid URL/);
  });

  test('fetchJson: redirect to a remote http URL refused (no retry, target never contacted)', async () => {
    const remoteRedirect = await errorOf(fetchJson(`${base}/remote-redirect`));
    const remoteRedirectAttempts = requests.filter(u => u === '/remote-redirect').length;
    expect(String(remoteRedirect?.message)).toMatch(/use https/);
    expect(remoteRedirectAttempts).toBe(1);
  });

  afterAll(() => {
    server.close();
  });

  test('fetchJson: remote http URL refused before any request (no retry)', async () => {
    const remoteHttp = await errorOf(fetchJson('http://example.com/schema.json'));
    expect(String(remoteHttp?.message)).toMatch(/use https/);
  });
})

describe('Test fetchJson cancellation', () => {
  // --- Download cancellation: updateSchema() hands fetchJson the progress
  // notification's token; the in-flight request must abort and never retry.
  interface FakeToken {
    isCancellationRequested: boolean;
    onCancellationRequested(fn: () => void): { dispose(): void };
  }
  const fakeToken = (cancelAfterMs?: number): CancellationToken => {
    const token: FakeToken = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        if (cancelAfterMs !== undefined) {
          setTimeout(() => { token.isCancellationRequested = true; fn(); }, cancelAfterMs);
        }
        return { dispose(): void { /* not observed by the stand-in */ } };
      }
    };
    return token as unknown as CancellationToken;
  };

  const cancelRequests: string[] = [];
  const cancelServer = http.createServer((req, res) => {
    cancelRequests.push(req.url ?? '');
    // Trickle the body: headers immediately, end only after a cancellation
    // (50 ms) could plausibly have fired.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
    setTimeout(() => res.end('"done"}'), 100);
  });

  let cancelBase: string = '';
  beforeAll(async () => {
    await new Promise<void>(resolve => cancelServer.listen(0, '127.0.0.1', resolve));
    cancelBase = `http://127.0.0.1:${(cancelServer.address() as AddressInfo).port}`;
  });

  const preCancelled = fakeToken();
  preCancelled.isCancellationRequested = true;

  test('fetchJson: pre-cancelled token -> rejected before any request', async () => {
    const preErr = await errorOf(fetchJson(`${cancelBase}/test1`, preCancelled));
    expect(preErr?.message).toMatch(/cancelled/i);
    expect(cancelRequests.filter(n => n === '/test1')).toHaveLength(0);
  })

  test('fetchJson: mid-flight cancellation -> request aborted, no retry', async () => {
    const midErr = await errorOf(fetchJson(`${cancelBase}/test2`, fakeToken(50)));
    expect(midErr?.message).toMatch(/cancelled/i);
    expect(cancelRequests.filter(n => n === '/test2')).toHaveLength(1);
  });

  test('fetchJson: non-cancelled token -> normal fetch', async () => {
    const live = await fetchJson(`${cancelBase}/test3`, fakeToken());
    expect((live as Record<string, unknown>).partial).toBe('done');
  });

  afterAll(() => {
    cancelServer.close();
  });
});

describe('Test urlPolicy', () => {
  test('urlPolicy: https allowed', () => {
    expect(urlPolicyError(new URL('https://raw.githubusercontent.com/x.json'))).toBeNull()
  });

  test('urlPolicy: http to localhost allowed', () => {
    expect(urlPolicyError(new URL('http://localhost:8080/x.json'))).toBeNull();
  });

  test('urlPolicy: http to 127.0.0.1 allowed', () => {
    expect(urlPolicyError(new URL('http://127.0.0.1/x.json'))).toBeNull();
  });

  test('urlPolicy: http to [::1] allowed', () => {
    expect(urlPolicyError(new URL('http://[::1]:9000/x.json'))).toBeNull();
  });

  test('urlPolicy: http to a remote host refused', () => {
    expect(urlPolicyError(new URL('http://example.com/x.json'))).toMatch(/use https/);
  });

  test('urlPolicy: other protocols refused', () => {
    expect(urlPolicyError(new URL('ftp://example.com/x.json'))).not.toBeNull();
  });

  test('urlPolicy: https -> http redirect refused, even to localhost', () => {
    expect(urlPolicyError(new URL('http://localhost/x.json'), new URL('https://example.com/x.json'))).toMatch(/refusing redirect from https/)
  });

  test('urlPolicy: http (local) -> https redirect allowed', () => {
    expect(urlPolicyError(new URL('https://example.com/x.json'), new URL('http://localhost/x.json'))).toBeNull();
  })
});

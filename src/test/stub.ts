/**
 * Shared test harness for the test suites: the Module._load hook that
 * serves a `vscode` stub to the extension modules (which only exist inside a
 * VS Code host), plus fake document/URI helpers used by more than one suite.
 */
import { createRequire } from 'module';

/**
 * Real Node require(), usable from both the plain-Node (CJS) suites and the
 * vitest (ESM) suite: needed to load the compiled dist/ modules through
 * Module._load so that the vscode stub hook applies to them.
 */
export const nodeRequire = createRequire(process.cwd() + '/');

/**
 * Fake Uri with the fields the extension reads (fsPath, scheme) plus a
 * toString() for the URI-keyed caches.
 * @param fsPath The file system path.
 * @param scheme The URI scheme (default `file`).
 * @returns A fake Uri.
 */
export function fileUri(fsPath: string, scheme = 'file'): any {
  return { fsPath, scheme, toString: () => `file://${fsPath}` };
}

/**
 * Build a fake TextDocument exposing just what the extension and providers
 * use, including a real offset -> line/character conversion (positionAt) so
 * diagnostics can be checked against exact lines.
 * @param text The document text.
 * @param overrides Optional properties to override the defaults.
 * @returns A fake TextDocument.
 */
export function fakeDoc(text: string, overrides: any = {}): any {
  const lines = text.split('\n');
  const lineStarts: number[] = [];
  let pos = 0;
  for (const line of lines) { lineStarts.push(pos); pos += line.length + 1; }
  return Object.assign({
    languageId: 'docker-compose',
    fileName: '/proj/compose.yaml',
    uri: fileUri('/proj/compose.yaml'),
    version: 1,
    getText: () => text,
    positionAt(offset: number) {
      let lo = 0, hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1;
      }
      return { line: lo, character: offset - lineStarts[lo] };
    }
  }, overrides);
}

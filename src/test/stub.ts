/**
 * Shared test harness for the plain-Node suites: the Module._load hook that
 * serves a `vscode` stub to the extension modules (which only exist inside a
 * VS Code host), plus fake document/URI helpers used by more than one suite.
 */

/**
 * Install a Module._load hook serving `stubVscode` for every
 * `require('vscode')`, including transitive ones. Must be called BEFORE the
 * modules under test are loaded (require() them afterwards, not with import).
 * @param stubVscode The object served as the vscode API.
 */
export function installVscodeStub(stubVscode: any): void {
  // Required with require() (not import) so that Module._load stays writable:
  // an `import * as` namespace copy would be read-only under esModuleInterop.
  const Module: any = require('module');
  const origLoad = Module._load;
  Module._load = function (request: string, ...rest: any[]) {
    if (request === 'vscode') return stubVscode;
    return origLoad.apply(this, [request, ...rest]);
  };
}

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

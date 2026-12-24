/**
 * Shared vi.mock("vscode") stub: exactly the subset of the vscode API the
 * extension and its providers touch, plus the observable state (log lines,
 * recorded diagnostics, warnings, settings) each suite can import directly.
 *
 * Usage in a test file — the factory is hoisted above every import, so it
 * loads this module dynamically; the static imports below give the test the
 * SAME state instances the stubbed vscode module writes into:
 *
 *   vi.mock("vscode", async () => {
 *     const { createVscodeStub } = await import("@test/mocks/vscode");
 *     return createVscodeStub({ get: () => "INFO" });
 *   });
 *
 * `options.get` replaces the workspace.getConfiguration() reader (defaults to
 * the shared `settings` record, which tests can mutate per test). Vitest gives
 * every test file its own module registry, so the state never leaks between
 * files; within one file it persists across tests (activate/loadValidator in
 * beforeAll, then assertions on what they recorded).
 */

// --- Observable state -------------------------------------------------------

/** Lines written to the output channel, in "[ts] [LEVEL] message" format. */
export const logLines: string[] = [];
/** Diagnostics recorded by the stubbed collection, keyed by uri.fsPath. */
export const storedDiagnostics = new Map<string, Diagnostic[]>();
/** Warning messages shown to the user (schema fallback tests). */
export const warnings: string[] = [];
/** Values served by the stubbed workspace.getConfiguration(). */
export const settings: Record<string, unknown> = {};
/** Listeners registered with workspace.onDidChangeConfiguration(). */
export const configListeners: Array<(event: unknown) => void> = [];
/** The fake workspace's open documents (driven by configuration tests). */
export const textDocuments: unknown[] = [];
/** Status bar items created by the stub, so tests can inspect their text
 * and visibility. */
export const statusBarItems: Array<{
  text: string;
  tooltip: string;
  command: string;
  visible: boolean;
  show(): void;
  hide(): void;
  dispose(): void;
}> = [];
/** Command handlers registered with commands.registerCommand(), by id. */
export const registeredCommands = new Map<string, () => unknown>();
/** Commands executed via commands.executeCommand(), with their arguments. */
export const executedCommands: Array<{ command: string; args: unknown[] }> = [];
/** Content providers registered per URI scheme (TextDocumentContentProvider). */
export const contentProviders = new Map<string, unknown>();
/** Transient messages shown via window.setStatusBarMessage(). */
export const statusBarMessages: Array<{ message: string; timeout?: number }> =
  [];
/** Listeners registered with workspace.onDidOpenTextDocument(). */
export const openDocumentListeners: Array<(document: unknown) => void> = [];
/** Listeners registered with workspace.onDidCloseTextDocument(). */
export const closeDocumentListeners: Array<(document: unknown) => void> = [];
/** Listeners registered with window.onDidChangeActiveTextEditor(). */
export const activeEditorListeners: Array<(editor: unknown) => void> = [];
/** The fake window's active editor (set via setActiveTextEditor). */
let activeEditor: unknown = undefined;

/**
 * Set the fake window's active editor and fire
 * onDidChangeActiveTextEditor(), like a user clicking a different tab.
 * @param editor The fake editor ({ document }), or undefined for none.
 */
export function setActiveTextEditor(editor: unknown): void {
  activeEditor = editor;
  activeEditorListeners.forEach((listener) => listener(editor));
}

// --- Minimal stand-ins for the vscode classes the source code constructs ----

export class Position {
  line: number;
  character: number;
  constructor(line: number, character: number) {
    this.line = line;
    this.character = character;
  }
}

export class Range {
  start: Position;
  end: Position;
  // Faithful to vscode.Range, which accepts either two Positions or four
  // numbers (startLine, startCharacter, endLine, endCharacter) — the lib
  // fallback in rangeFromOffsets() uses the 4-number form.
  constructor(
    a: Position | number,
    b: Position | number,
    c?: number,
    d?: number,
  ) {
    if (typeof a === "number") {
      this.start = new Position(a, b as number);
      this.end = new Position(c ?? 0, d ?? 0);
    } else {
      this.start = a;
      this.end = b as Position;
    }
  }
}

/** Mock of vscode.Location: a URI plus the target range. */
export class Location {
  uri: unknown;
  range: Range;
  constructor(uri: unknown, range: Range) {
    this.uri = uri;
    this.range = range;
  }
}

/** Mock of vscode.FoldingRange: a start/end line pair (kind unused so far). */
export class FoldingRange {
  start: number;
  end: number;
  kind?: number;
  constructor(start: number, end: number, kind?: number) {
    this.start = start;
    this.end = end;
    this.kind = kind;
  }
}

export class Diagnostic {
  range: Range;
  message: string;
  severity?: number;
  tags?: number[];
  // severity is optional, as in the real vscode API.
  constructor(range: Range, message: string, severity?: number) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

export class Hover {
  contents: unknown;
  constructor(contents: unknown) {
    this.contents = contents;
  }
}

export class MarkdownString {
  value: string;
  constructor(value: string) {
    this.value = value;
  }
}

export class CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  constructor(label: string, kind?: number) {
    this.label = label;
    this.kind = kind;
  }
}

export class DocumentSymbol {
  name: string;
  detail: string;
  kind: number;
  range: Range;
  selectionRange: Range;
  children: DocumentSymbol[];
  constructor(
    name: string,
    detail: string,
    kind: number,
    range: Range,
    selectionRange: Range,
  ) {
    this.name = name;
    this.detail = detail;
    this.kind = kind;
    this.range = range;
    this.selectionRange = selectionRange;
    this.children = [];
  }
}

/** A single text edit produced by a WorkspaceEdit (mock of vscode.TextEdit). */
export class TextEdit {
  range: Range;
  newText: string;
  constructor(range: Range, newText: string) {
    this.range = range;
    this.newText = newText;
  }
}

/**
 * Mock of vscode.WorkspaceEdit: records delete()/replace() calls per URI so
 * tests can inspect the edits a code action would perform via get(uri).
 */
export class WorkspaceEdit {
  private readonly edits = new Map<string, TextEdit[]>();

  delete(uri: { toString(): string }, range: Range): void {
    this.push(uri, new TextEdit(range, ""));
  }

  replace(uri: { toString(): string }, range: Range, newText: string): void {
    this.push(uri, new TextEdit(range, newText));
  }

  /** The edits recorded for a URI (empty array when there are none). */
  get(uri: { toString(): string }): TextEdit[] {
    return this.edits.get(uri.toString()) ?? [];
  }

  private push(uri: { toString(): string }, edit: TextEdit): void {
    const key = uri.toString();
    const list = this.edits.get(key) ?? [];
    list.push(edit);
    this.edits.set(key, list);
  }
}

/** Mock of vscode.CodeAction: a titled quick fix with an optional edit. */
export class CodeAction {
  title: string;
  kind: unknown;
  edit?: WorkspaceEdit;
  isPreferred?: boolean;
  constructor(title: string, kind?: unknown) {
    this.title = title;
    this.kind = kind;
  }
}

/** Mock of vscode.EventEmitter: records listeners so tests can observe fire(). */
export class EventEmitter<T> {
  private listeners: Array<(value: T) => unknown> = [];

  public readonly event = (listener: (value: T) => unknown) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };

  public fire(value: T): void {
    this.listeners.forEach((listener) => listener(value));
  }

  public dispose(): void {
    this.listeners = [];
  }
}

/** Shape of a mocked vscode.Uri: structurally compatible with the real one. */
interface MockUri {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
  fsPath: string;
  with(change: {
    scheme?: string;
    authority?: string;
    path?: string;
    query?: string | null;
    fragment?: string;
  }): MockUri;
  toJSON(): string;
  toString(): string;
}

/**
 * Minimal vscode.Uri look-alike: parse() builds a structurally compatible
 * object (the fields tests and source code actually read); with() is a rough
 * approximation (re-parses a rebuilt string) since no test needs its exact
 * semantics.
 */
export const Uri = {
  parse(value: string): MockUri {
    const [withoutQuery, query = ""] = value.split("?");
    const scheme = withoutQuery.split(":")[0] ?? "";
    const authorityAndPath = withoutQuery.split("://")[1] ?? "";
    const path = authorityAndPath.split("/").slice(1).join("/");
    const authority =
      path === authorityAndPath ? "" : (authorityAndPath.split("/")[0] ?? "");
    return {
      scheme,
      authority,
      path,
      query,
      fragment: "",
      fsPath: path,
      with: (change: Record<string, string | null>): MockUri => {
        const merge = (part: string | null | undefined, fallback: string) =>
          part === null ? "" : (part ?? fallback);
        const rebuilt = [
          merge(change.scheme, scheme),
          "://",
          merge(change.authority, authority),
          "/",
          merge(change.path, path),
          query || change.query ? `?${merge(change.query, query)}` : "",
        ].join("");
        return Uri.parse(rebuilt);
      },
      toJSON: () => value,
      toString: () => value,
    };
  },
};

// --- The stub itself --------------------------------------------------------

/** LogOutputChannel look-alike: level methods record in one uniform stream. */
function createOutputChannel() {
  return {
    appendLine(line: string) {
      logLines.push(line);
    },
    trace(message: string) {
      logLines.push(`[${new Date().toISOString()}] [TRACE] ${message}`);
    },
    debug(message: string) {
      logLines.push(`[${new Date().toISOString()}] [DEBUG] ${message}`);
    },
    info(message: string) {
      logLines.push(`[${new Date().toISOString()}] [INFO] ${message}`);
    },
    warn(message: string) {
      logLines.push(`[${new Date().toISOString()}] [WARN] ${message}`);
    },
    error(message: string) {
      logLines.push(`[${new Date().toISOString()}] [ERROR] ${message}`);
    },
    show() {},
    dispose() {},
  };
}

/**
 * Build the vscode stub. Call from a vi.mock("vscode") factory (see the file
 * header); every call within one test file shares the state exported above.
 * @param options.get Replaces the workspace.getConfiguration() value reader.
 * @returns The object vi.mock("vscode") should return.
 */
export function createVscodeStub(
  options: { get?: (key: string) => unknown } = {},
): Record<string, unknown> {
  interface Extension {
    packageJSON: {
      id: string;
      displayName: string;
    };
  }
  // Faithful to vscode's get(key, defaultValue): the default applies when
  // the setting is unset, so getConfig() callers see their defaults.
  const get =
    options.get ??
    ((key: string, defaultValue?: unknown) =>
      key in settings ? settings[key] : defaultValue);
  return {
    Position,
    Range,
    Diagnostic,
    Hover,
    MarkdownString,
    FoldingRange,
    CompletionItem,
    DocumentSymbol,
    TextEdit,
    WorkspaceEdit,
    CodeAction,
    Location,
    EventEmitter,
    Uri,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    DiagnosticTag: { Unnecessary: 1, Deprecated: 2 },
    CodeActionKind: { QuickFix: "quickfix" },
    CompletionItemKind: { Property: 9, Keyword: 13, EnumMember: 19, Value: 11 },
    SymbolKind: { Object: 18, Property: 6 },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: { fsPath?: string } | null, diags: Diagnostic[]) =>
          storedDiagnostics.set(uri?.fsPath ?? "", diags),
        delete: (uri: { fsPath?: string } | null) =>
          storedDiagnostics.delete(uri?.fsPath ?? ""),
      }),
      registerHoverProvider: () => ({ dispose() {} }),
      registerCompletionItemProvider: () => ({ dispose() {} }),
      registerDocumentSymbolProvider: () => ({ dispose() {} }),
      registerDefinitionProvider: () => ({ dispose() {} }),
      registerReferenceProvider: () => ({ dispose() {} }),
      registerRenameProvider: () => ({ dispose() {} }),
      registerFoldingRangeProvider: () => ({ dispose() {} }),
      // Both spellings: the code registers via the plural name (the one
      // @types/vscode 1.102 declares), the singular is the modern runtime name.
      registerCodeActionProvider: () => ({ dispose() {} }),
      registerCodeActionsProvider: () => ({ dispose() {} }),
      setTextDocumentLanguage: async () => {},
    },
    workspace: {
      onDidOpenTextDocument: (listener: (document: unknown) => void) => {
        openDocumentListeners.push(listener);
        return { dispose() {} };
      },
      onDidChangeTextDocument: () => ({ dispose() {} }),
      onDidCloseTextDocument: (listener: (document: unknown) => void) => {
        closeDocumentListeners.push(listener);
        return { dispose() {} };
      },
      onDidChangeConfiguration: (listener: (event: unknown) => void) => {
        configListeners.push(listener);
        return { dispose() {} };
      },
      textDocuments,
      getConfiguration: () => ({ get }),
      registerTextDocumentContentProvider: (
        scheme: string,
        provider: unknown,
      ) => {
        contentProviders.set(scheme, provider);
        return { dispose() {} };
      },
    },
    extensions: {
      onDidChange: () => ({ dispose() {} }),
      getExtension: (name: string): Extension | undefined => {
        const testPackages = [{ id: "test", displayName: "Hello World" }];
        let extension: Extension | undefined = undefined;
        testPackages.forEach((v) => {
          if (v.id == name) {
            extension = { packageJSON: v };
          }
        });
        return extension;
      },
    },
    commands: {
      registerCommand: (id: string, handler: () => unknown) => {
        registeredCommands.set(id, handler);
        return { dispose() {} };
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        executedCommands.push({ command, args });
      },
    },
    window: {
      get activeTextEditor() {
        return activeEditor;
      },
      onDidChangeActiveTextEditor: (listener: (editor: unknown) => void) => {
        activeEditorListeners.push(listener);
        return { dispose() {} };
      },
      showErrorMessage: async () => {},
      showWarningMessage: (message: string) => {
        warnings.push(message);
        return Promise.resolve();
      },
      showInformationMessage: async () => {},
      setStatusBarMessage: (message: string, timeout?: number) => {
        statusBarMessages.push({ message, timeout });
        return { dispose() {} };
      },
      createOutputChannel,
      // Runs the task immediately; tests mock the work (e.g. fetchJson).
      withProgress: (
        _options: unknown,
        task: (
          progress: { report(value: unknown): void },
          token: { isCancellationRequested: boolean },
        ) => Promise<unknown>,
      ) => task({ report() {} }, { isCancellationRequested: false }),
      createStatusBarItem: () => {
        const item = {
          text: "",
          tooltip: "",
          command: "",
          visible: false,
          show() {
            item.visible = true;
          },
          hide() {
            item.visible = false;
          },
          dispose() {},
        };
        statusBarItems.push(item);
        return item;
      },
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  };
}

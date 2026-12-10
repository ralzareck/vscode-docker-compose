/**
 * Docker Compose Syntax — extension entry point.
 *
 * This file only wires the sub-modules together; the features live in:
 * - ./tools/constants     shared configuration values
 * - ./tools/logging       output-channel logging
 * - ./schema              ajv validator lifecycle + "Update Compose Schema" command
 * - ./validation          compose-file recognition and schema diagnostics
 * - ./hoverProvider       editor hover provider (uses the pure ./tools/hover helpers)
 * - ./completionProvider  editor completion provider (IntelliSense from the schema)
 * - ./symbolProvider      document symbol provider (Outline, breadcrumbs, Ctrl+Shift+O)
 */
import * as vscode from 'vscode';
import { initOutputChannel, log } from './tools/logging';
import { getValidator, loadValidator, updateSchema } from './schema';
import { initDiagnostics, isComposeDocument, revalidateAll, validateDocument, validateText } from './validation';
import { hoverSelector, invalidateYamlDoc, provideHover } from './hoverProvider';
import { provideCompletionItems } from './completionProvider';
import { provideDocumentSymbols } from './symbolProvider';

/** 
 * Extension entry point when activated: wire up diagnostics, commands and the hover provider. 
 * @param context The extension context provided by VSCode.
 */
export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = initDiagnostics();
  const outputChannel = initOutputChannel();
  context.subscriptions.push(diagnostics, outputChannel);

  loadValidator(context);
  const loaded = getValidator();
  log(`extension activated (schema: ${loaded ? loaded.version : 'NOT LOADED'})`);

  context.subscriptions.push(
    // Validate every compose document as soon as it is opened or edited.
    vscode.workspace.onDidOpenTextDocument(validateDocument),
    vscode.workspace.onDidChangeTextDocument(event => {
      // The cached AST is stale once the document version changes.
      invalidateYamlDoc(event.document);
      validateDocument(event.document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      diagnostics.delete(document.uri);
      invalidateYamlDoc(document);
    }),
    vscode.commands.registerCommand('docker-compose-syntax.updateSchema', async () => {
      // updateSchema() returns the new schema version, or null on failure
      // (the error is already shown to the user in that case).
      const version = await updateSchema(context);
      if (version !== null) {
        revalidateAll();
        await vscode.window.showInformationMessage(`Docker Compose Syntax: schema updated (${version})`);
      }
    }),
    vscode.commands.registerCommand('docker-compose-syntax.showOutput', () => outputChannel.show(true)),
    vscode.languages.registerHoverProvider(hoverSelector(), {
      provideHover: (document: vscode.TextDocument, position: vscode.Position) => provideHover(document, position)
    }),
    // Schema-driven completions: ':' and '"' re-trigger the popup when a
    // value is being typed after a key.
    vscode.languages.registerCompletionItemProvider(hoverSelector(), {
      provideCompletionItems: (document: vscode.TextDocument, position: vscode.Position) =>
        provideCompletionItems(document, position)
    }, ':', '"'),
    // Structure of the file for the Outline view, breadcrumbs and
    // "Go to Symbol in Editor" (AST-based, works without a loaded schema).
    vscode.languages.registerDocumentSymbolProvider(hoverSelector(), {
      provideDocumentSymbols: (document: vscode.TextDocument) => provideDocumentSymbols(document)
    })
  );

  // Validate documents that were already open before activation.
  vscode.workspace.textDocuments.forEach(validateDocument);
}

/** 
 * Extension entry point when deactivated: does nothing.
 */
export function deactivate(): void {}

// Re-exported so the test suite (which loads this compiled entry point and
// stubs the vscode API) can exercise the validation logic directly.
export { isComposeDocument, validateDocument, validateText };

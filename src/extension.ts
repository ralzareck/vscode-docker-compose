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
import { COMPOSE_FILE_GLOBS } from './tools/constants';
import { getValidator, loadValidator, updateSchema } from './schema';
import { initDiagnostics, isComposeDocument, validateDocument, validateText } from './validation';
import { composeSelector, invalidateYamlDoc, provideHover } from './hoverProvider';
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
  log(`Extension activated, schema: ${loaded ? loaded.version : 'NOT LOADED'}`);

  // One selector for both providers, computed once (it builds the glob list).
  const selector = composeSelector();
  log(`Documents selected: ${JSON.stringify(COMPOSE_FILE_GLOBS)}`, "INFO");
  context.subscriptions.push(
    // Validate every compose document as soon as it is opened or edited.
    vscode.workspace.onDidOpenTextDocument(validateDocument),
    // The YAML AST cache detects edits by document version: no invalidation needed here.
    vscode.workspace.onDidChangeTextDocument(event => validateDocument(event.document)),
    vscode.workspace.onDidCloseTextDocument(document => {
      diagnostics.delete(document.uri);
      invalidateYamlDoc(document);
    }),
    // Turning includeYml on or off changes which open documents are compose
    // files: validate the new ones, drop the diagnostics of the others.
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('dockerComposeSyntax.includeYml')) {
        vscode.workspace.textDocuments.forEach(document => {
          if (isComposeDocument(document)) {
            validateDocument(document);
          } else {
            diagnostics.delete(document.uri);
          }
        });
      }
      if (event.affectsConfiguration('dockerComposeSyntax.warnObsoleteVersion')) {
        vscode.workspace.textDocuments.forEach(validateDocument);
      }
    }),
    vscode.commands.registerCommand('docker-compose-syntax.updateSchema', async () => {
      // updateSchema() returns the new schema version, or null on failure
      // (the error is already shown to the user in that case).
      const version = await updateSchema(context);
      if (version !== null) {
        vscode.workspace.textDocuments.forEach(validateDocument);
        await vscode.window.showInformationMessage(`Docker Compose Syntax: schema updated (${version})`);
      }
    }),
    vscode.commands.registerCommand('docker-compose-syntax.showOutput', () => outputChannel.show(true)),
    // The provider functions have exactly the (document, position) signature
    // the providers call with, so they can be referenced directly.
    vscode.languages.registerHoverProvider(selector, { provideHover }),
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

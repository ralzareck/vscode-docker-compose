/**
 * Docker Compose Syntax — extension entry point.
 *
 * This file is the composition root: it resolves the singletons, injects the
 * SchemaProvider into the feature providers and wires everything together.
 * The features live in:
 * - @src/schema/schemaProvider  schema lifecycle (cache, schema, validator) plus
 *                             the "Update Compose Schema" command
 * - @src/features/diagnostic  compose-file recognition and schema diagnostics
 * - @src/features/hover       editor hover provider (pure logic in @src/lib:
 *                             path walking, schema lookup, Markdown rendering)
 * - @src/features/completion  editor completion provider (IntelliSense from the schema)
 * - @src/features/symbol      document symbol provider (Outline, breadcrumbs, Ctrl+Shift+O)
 * - @src/features/definition   definition & references providers for YAML
 *                             anchors/aliases (*alias -> &anchor and back)
 * - @src/features/rename       rename provider for compose cross-references
 *                             (services, networks, volumes, configs, secrets)
 */
import * as vscode from "vscode";
import { isComposeDocument } from "@src/lib/config";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { invalidateYamlDoc } from "@src/lib/yaml/yamlDocs";
import { composeSelector } from "@src/lib/documentSelector";

import { findConflicts } from "@src/extensionConflicts";
import { HoverProvider } from "@src/features/hover/hoverProvider";
import { CompletionItemProvider } from "@src/features/completion/completionProvider";
import { DocumentSymbolProvider } from "@src/features/symbol/symbolProvider";
import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { CodeActionProvider } from "@src/features/codeaction/codeActionProvider";
import { DefinitionProvider } from "@src/features/definition/definitionProvider";
import { ReferencesProvider } from "@src/features/definition/referencesProvider";
import { RenameProvider } from "@src/features/rename/renameProvider";
import { FoldingRangeProvider } from "@src/features/folding/foldingRangeProvider";
import { SchemaStatusBar } from "@src/features/statusbar/schemaStatusBar";
import {
  SchemaViewer,
  SCHEMA_SCHEME,
  schemaUri,
} from "@src/schema/schemaViewer";

import { Logger } from "@src/lib/logger/logProvider";

/**
 * Extension entry point when activated: wire up diagnostics, commands and the hover provider.
 * @param context The extension context provided by VSCode.
 */
export function activate(context: vscode.ExtensionContext): void {
  const logger = Logger.getInstance();
  logger.setLevelFromConfig();
  const diagnosticProvider = DiagnosticProvider.getInstance();
  const schemaProvider = SchemaProvider.getInstance();
  context.subscriptions.push(
    diagnosticProvider.getDiagnostics(),
    logger.getChannel(),
  );

  schemaProvider.loadValidator(context);
  const loadedValidator = schemaProvider.getValidator();
  logger.info(
    `Extension activated, schema: ${loadedValidator ? loadedValidator.version : "NOT LOADED"}`,
  );

  // Status bar: which schema is active, click to update it. The items are
  // visible only while a compose document is the active editor; the active
  // editor is reported below and after every editor change.
  const statusBar = new SchemaStatusBar();
  context.subscriptions.push(statusBar);
  statusBar.update(loadedValidator);

  // One hook for both surfaces that depend on which editor is focused:
  // - the status bar items follow the active document (a schema is only
  //   relevant while a compose file is on screen), and
  // - the active compose document is re-validated. That last part is
  //   defense in depth for language-mode switches: VS Code fires no dedicated
  //   event when a document's languageId changes (microsoft/vscode#110491) —
  //   it treats a mode change as close + open on the extension host
  //   (extHostDocuments.$acceptModelLanguageChanged), which already triggers
  //   re-validation through the handlers below; re-validating on focus keeps
  //   the guarantee even if that platform behaviour ever changes.
  const refreshForActiveEditor = (): void => {
    const document = vscode.window.activeTextEditor?.document;
    statusBar.setActiveDocument(document);
    // validateDocument ignores non-compose documents on its own.
    if (document) {
      diagnosticProvider.validateDocument(document);
    }
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => refreshForActiveEditor()),
  );
  refreshForActiveEditor();

  // Read-only viewer for the schema content under the custom compose-schema:
  // scheme (the (json) status bar item opens it); refreshes in place when the
  // schema changes.
  const schemaViewer = new SchemaViewer();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      SCHEMA_SCHEME,
      schemaViewer,
    ),
    schemaViewer,
  );
  // Feed the viewer right away: VS Code restores an open compose-schema:
  // tab after a window reload, and it would otherwise show empty content
  // until the user clicks the status bar item again.
  schemaViewer.setSchema(schemaProvider.getSchema());

  // Aftermath shared by every path that lands a fresh schema (the update
  // command and the background auto-update): sync the status bar and an
  // already-open schema viewer, then re-validate every open document
  // against the new schema.
  const afterSchemaUpdate = (): void => {
    statusBar.update(schemaProvider.getValidator());
    schemaViewer.setSchema(schemaProvider.getSchema());
    vscode.workspace.textDocuments.forEach((document) =>
      diagnosticProvider.validateDocument(document),
    );
  };

  // Auto-update: refresh a stale downloaded schema in the background (opt-in,
  // dockerComposeSyntax.autoUpdateDays). Not awaited so activation is never
  // delayed; when a fresh schema lands, every open document is re-validated.
  void schemaProvider.autoUpdateIfStale(context).then((version) => {
    if (version !== null) {
      afterSchemaUpdate();
      // The update happened in the background: say so only when the user
      // actually has the viewer open (its content just changed under their
      // eyes). A transient status bar message, not a modal popup — and
      // nothing at all when no viewer is open.
      if (schemaViewer.isOpen()) {
        vscode.window.setStatusBarMessage(
          `Docker Compose Syntax: schema auto-updated to ${version}`,
          10_000,
        );
      }
    }
  });

  findConflicts();
  // One selector for both providers, computed once (it builds the glob list).
  const selector = composeSelector();
  context.subscriptions.push(
    // Validate every compose document as soon as it is opened or edited.
    vscode.workspace.onDidOpenTextDocument((document) =>
      diagnosticProvider.validateDocument(document),
    ),
    // The YAML AST cache detects edits by document version: no invalidation needed here.
    vscode.workspace.onDidChangeTextDocument((event) =>
      diagnosticProvider.validateDocument(event.document),
    ),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diagnosticProvider.deleteDiagnostic(document.uri);
      invalidateYamlDoc(document);
    }),
    // NOTE: VS Code also fires close + open when only a document's language
    // mode changes (extHostDocuments.$acceptModelLanguageChanged: "Treat a
    // language change as a remove + add"), so a switch between the plain and
    // the Jinja compose mode re-validates with the new mode through these two
    // handlers — no dedicated language-change event is needed.
    vscode.extensions.onDidChange(() => {
      findConflicts();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      // One gate for the whole section: affectsConfiguration() matches the
      // section itself and everything below it, so unrelated configuration
      // changes (any other extension's settings) short-circuit here instead
      // of walking three sub-setting checks.
      if (!event.affectsConfiguration("dockerComposeSyntax")) {
        return;
      }
      const affects = (setting: string): boolean =>
        event.affectsConfiguration(`dockerComposeSyntax.${setting}`);
      // Turning includeYml on or off changes which open documents are compose
      // files: validate the new ones, drop the diagnostics of the others.
      if (affects("includeYml")) {
        vscode.workspace.textDocuments.forEach((document) => {
          if (isComposeDocument(document)) {
            diagnosticProvider.validateDocument(document);
          } else {
            diagnosticProvider.deleteDiagnostic(document.uri);
          }
        });
      }
      if (affects("warnObsoleteVersion")) {
        vscode.workspace.textDocuments.forEach((document) =>
          diagnosticProvider.validateDocument(document),
        );
      }
      if (affects("logLevel")) {
        logger.setLevelFromConfig();
      }
    }),
    vscode.commands.registerCommand(
      "docker-compose-syntax.updateSchema",
      async () => {
        // updateSchema() returns the new schema version, or null on failure
        // (the error is already shown to the user in that case).
        const version = await schemaProvider.updateSchema(context);
        if (version !== null) {
          // Keep the status bar and an already-open schema viewer in sync.
          statusBar.update(schemaProvider.getValidator());
          schemaViewer.setSchema(schemaProvider.getSchema());
          vscode.workspace.textDocuments.forEach((document) =>
            diagnosticProvider.validateDocument(document),
          );
          await vscode.window.showInformationMessage(
            `Docker Compose Syntax: schema updated (${version})`,
          );
        }
      },
    ),
    vscode.commands.registerCommand("docker-compose-syntax.showOutput", () =>
      logger.getChannel().show(true),
    ),
    // Open the read-only schema viewer (the (json) status bar item points
    // here). Rejected when no schema is loaded: validation, hover and
    // completion are disabled then anyway.
    vscode.commands.registerCommand(
      "docker-compose-syntax.showSchema",
      async () => {
        const schema = schemaProvider.getSchema();
        if (!schema) {
          await vscode.window.showInformationMessage(
            "Docker Compose Syntax: no schema is loaded; validation is disabled.",
          );
          return;
        }
        // Serving from memory: an already-open viewer refreshes in place.
        schemaViewer.setSchema(schema);
        const uri = schemaUri();
        await vscode.commands.executeCommand("vscode.open", uri);
        // Custom-scheme documents open as plain text: set the JSON language
        // so highlighting and folding apply.
        const document = vscode.workspace.textDocuments.find(
          (candidate) => candidate.uri.toString() === uri.toString(),
        );
        if (document && document.languageId !== "json") {
          await vscode.languages.setTextDocumentLanguage(document, "json");
        }
      },
    ),
    // The provider functions have exactly the (document, position) signature
    // the providers call with, so they can be referenced directly.
    vscode.languages.registerHoverProvider(
      selector,
      // The schema provider is injected so the feature providers never reach
      // the global singleton themselves (extension.ts is the composition root).
      new HoverProvider(schemaProvider),
    ),
    // Schema-driven completions: ':' and '"' re-trigger the popup when a
    // value is being typed after a key.
    vscode.languages.registerCompletionItemProvider(
      selector,
      new CompletionItemProvider(schemaProvider),
      ":",
      '"',
    ),
    // Structure of the file for the Outline view, breadcrumbs and
    // "Go to Symbol in Editor" (AST-based, works without a loaded schema).
    vscode.languages.registerDocumentSymbolProvider(
      selector,
      new DocumentSymbolProvider(),
    ),
    // Collapsible regions for block mappings/sequences (AST-based, works
    // without a loaded schema, like the symbol provider).
    vscode.languages.registerFoldingRangeProvider(
      selector,
      new FoldingRangeProvider(),
    ),
    // Quick fixes for this extension's diagnostics (e.g. removing the
    // obsolete `version` key) from the light-bulb / "Quick Fix" menu.
    // (registerCodeActionsProvider is the name @types/vscode 1.102 declares;
    // at runtime it is the same registration as registerCodeActionProvider.)
    vscode.languages.registerCodeActionsProvider(
      selector,
      new CodeActionProvider(schemaProvider),
    ),
    // Navigation for YAML anchors/aliases: Go to Definition on a *name alias
    // jumps to the &name anchor, Find All References on an anchor lists its
    // alias uses. Real compose files share config through anchors; the
    // providers are AST-only (no schema needed) and cheap per request.
    vscode.languages.registerDefinitionProvider(
      selector,
      new DefinitionProvider(),
    ),
    vscode.languages.registerReferenceProvider(
      selector,
      new ReferencesProvider(),
    ),
    // Rename for compose cross-references: F2 on a service/network/volume/
    // config/secret name (definition or reference) updates every occurrence
    // in the document. AST-only, like the navigation above.
    vscode.languages.registerRenameProvider(selector, new RenameProvider()),
  );

  // Validate documents that were already open before activation.
  vscode.workspace.textDocuments.forEach((document) =>
    diagnosticProvider.validateDocument(document),
  );
}

/**
 * Extension entry point when deactivated: does nothing.
 */
export function deactivate(): void {}

// Re-exported so the test suite (which loads this compiled entry point and
// stubs the vscode API) can exercise the validation logic directly.
export { isComposeDocument };

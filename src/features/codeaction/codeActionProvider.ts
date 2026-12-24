/**
 * VS Code code action provider: quick fixes for the diagnostics this
 * extension reports.
 *
 * Two fixes:
 * - the diagnostic warning about the obsolete top-level `version:` key (see
 *   OBSOLETE_VERSION_MESSAGE in the diagnostic constants) gets a preferred
 *   "Remove obsolete 'version' key" action that deletes the whole line;
 * - an unknown-property diagnostic ("must NOT have ... properties: 'x'") gets
 *   a "Rename to '...'" action when a schema-known property name is close
 *   enough to be a typo of the offending one (Levenshtein distance, see
 *   @src/lib/editDistance).
 * Fixes are matched by source + message shape, so diagnostics from other
 * extensions never trigger them.
 */
import * as vscode from "vscode";

import { branchesOf, lookupSchemaPath } from "@src/lib/schemaLookup";
import type { SchemaRoot } from "@src/lib/schemaLookup";
import { closestMatch } from "@src/lib/editDistance";
import { wholeLineRange } from "@src/lib/lineRanges";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { pathAtOffset } from "@src/lib/yaml/yamlPath";

import {
  DIAGNOSTIC_SOURCE,
  OBSOLETE_VERSION_MESSAGE,
} from "@src/features/diagnostic/diagnosticConstants";
import { SchemaProvider } from "@src/schema/schemaProvider";

/** Title of the quick fix offered on the obsolete-`version` warning. */
const REMOVE_VERSION_TITLE = "Remove obsolete 'version' key";

/** Matches the unknown-property messages describeAjvError() builds for
 * additionalProperties / unevaluatedProperties errors. */
const UNKNOWN_PROPERTY_MESSAGE =
  /^must NOT have (?:unevaluated|additional) properties: '(.+)'$/;

export class CodeActionProvider implements vscode.CodeActionProvider {
  constructor(private readonly schemaProvider: SchemaProvider) {}

  /**
   * Offer a quick fix for every supported diagnostic found in the requested
   * range (VS Code passes the diagnostics overlapping it in context).
   * @param document The document the action applies to.
   * @param _range The range requested (unused; context.diagnostics is used).
   * @param context The code action context with the candidate diagnostics.
   * @returns The quick fixes, empty when none applies.
   */
  public provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== DIAGNOSTIC_SOURCE) {
        continue;
      }
      if (diagnostic.message === OBSOLETE_VERSION_MESSAGE) {
        const action = new vscode.CodeAction(
          REMOVE_VERSION_TITLE,
          vscode.CodeActionKind.QuickFix,
        );
        action.isPreferred = true;
        action.edit = new vscode.WorkspaceEdit();
        action.edit.delete(
          document.uri,
          wholeLineRange(document, diagnostic.range.start.line),
        );
        actions.push(action);
        // At most one obsolete-version warning is reported per document.
        break;
      }
      const unknownProperty = UNKNOWN_PROPERTY_MESSAGE.exec(
        diagnostic.message,
      )?.[1];
      if (unknownProperty !== undefined) {
        const action = this.renameAction(document, diagnostic, unknownProperty);
        if (action) {
          actions.push(action);
        }
      }
    }
    return actions;
  }

  /**
   * Build the "Rename to '...'" quick fix for an unknown property, or null
   * when no schema property is close enough to be a plausible typo (or the
   * schema/AST is unavailable).
   * @param document The document the diagnostic was reported on.
   * @param diagnostic The unknown-property diagnostic; its range covers the
   *   offending key token.
   * @param unknownProperty The property name the schema rejected.
   * @returns The rename action, or null.
   */
  private renameAction(
    document: vscode.TextDocument,
    diagnostic: vscode.Diagnostic,
    unknownProperty: string,
  ): vscode.CodeAction | null {
    const schema = this.schemaProvider.getSchema();
    if (!schema) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }
    // The diagnostic range covers the offending key, so its start offset
    // resolves to a path ending in that key; the parent path carries the
    // object whose schema lists the allowed properties.
    const path = pathAtOffset(
      yamlDoc,
      document.offsetAt(diagnostic.range.start),
    );
    if (!path || path[path.length - 1] !== unknownProperty) {
      return null;
    }
    const suggestion = closestMatch(
      unknownProperty,
      this.allowedPropertyNames(schema, path.slice(0, -1)),
    );
    if (!suggestion) {
      return null;
    }
    const action = new vscode.CodeAction(
      `Rename to '${suggestion}'`,
      vscode.CodeActionKind.QuickFix,
    );
    action.edit = new vscode.WorkspaceEdit();
    // Preserve the key's quoting style: replacing `"enviroment"` with a bare
    // `environment` would silently drop the quotes.
    const original = document.getText(diagnostic.range);
    const quote = original.startsWith("'")
      ? "'"
      : original.startsWith('"')
        ? '"'
        : "";
    action.edit.replace(
      document.uri,
      diagnostic.range,
      `${quote}${suggestion}${quote}`,
    );
    return action;
  }

  /**
   * Every property name the schema allows at the given path, across all
   * composition branches (compose-spec layers its service schema through
   * allOf, so the names live on several branches).
   * @param schema The root of the schema document.
   * @param path The path of the object holding the unknown property.
   * @returns The allowed property names (may be empty when the path has no
   *   schema counterpart, e.g. free-form service names).
   */
  private allowedPropertyNames(
    schema: SchemaRoot,
    path: Array<string | number>,
  ): string[] {
    const parent = lookupSchemaPath(schema, path);
    if (!parent) {
      return [];
    }
    const names = new Set<string>();
    for (const branch of branchesOf(parent, schema)) {
      const properties = branch.properties;
      if (properties && typeof properties === "object") {
        for (const name of Object.keys(properties)) {
          names.add(name);
        }
      }
    }
    return [...names];
  }
}

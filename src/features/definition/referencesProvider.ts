/**
 * VS Code references provider for YAML anchors and aliases: Find All
 * References on a `&name` anchor definition (the token or the anchored
 * content) lists every `*name` alias use in the document, including the
 * `<<: *name` merge uses.
 *
 * The AST work lives in @src/lib/yaml/yamlAnchors; the parsed documents come
 * from the shared per-document YAML AST cache.
 */
import * as vscode from "vscode";

import {
  anchorAtOffset,
  anchorTokenStart,
  collectAliasUses,
} from "@src/lib/yaml/yamlAnchors";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { rangeFromOffsets } from "@src/lib/yaml/yamlAst";
import { isComposeDocument } from "@src/lib/config";

export class ReferencesProvider implements vscode.ReferenceProvider {
  /**
   * References of an anchor: every `*name` alias use, in document order.
   * With includeDeclaration (Shift+Alt+F12 sets it to true), the `&name`
   * definition location is listed first.
   */
  public provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: { includeDeclaration: boolean },
  ): vscode.Location[] {
    if (!isComposeDocument(document)) {
      return [];
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return [];
    }
    const text = document.getText();
    const anchor = anchorAtOffset(yamlDoc, document.offsetAt(position), text);
    if (!anchor || !Array.isArray(anchor.node.range)) {
      return [];
    }
    const locations: vscode.Location[] = [];
    if (context.includeDeclaration) {
      const tokenStart = anchorTokenStart(
        text,
        anchor.name,
        anchor.node.range[0],
      );
      const start = tokenStart ?? anchor.node.range[0];
      const end =
        tokenStart !== null
          ? tokenStart + anchor.name.length + 1
          : anchor.node.range[anchor.node.range.length - 1];
      locations.push(
        new vscode.Location(
          document.uri,
          rangeFromOffsets(document, start, end),
        ),
      );
    }
    for (const use of collectAliasUses(yamlDoc)) {
      if (use.name === anchor.name) {
        locations.push(
          new vscode.Location(
            document.uri,
            rangeFromOffsets(document, use.start, use.end),
          ),
        );
      }
    }
    return locations;
  }
}

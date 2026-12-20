/**
 * VS Code definition provider for YAML anchors and aliases: Go to Definition
 * on a `*name` alias (including `<<: *name` merge keys) jumps to the `&name`
 * anchor definition in the same document.
 *
 * Real compose files share service configuration through anchors, and
 * Compose gives no navigation for them. The AST work lives in
 * @src/lib/yaml/yamlAnchors; the parsed documents come from the shared
 * per-document YAML AST cache.
 */
import * as vscode from "vscode";

import {
  aliasAtOffset,
  anchorTokenStart,
  collectAnchors,
} from "@src/lib/yaml/yamlAnchors";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { rangeFromOffsets } from "@src/lib/yaml/yamlAst";
import { isComposeDocument } from "@src/lib/config";

export class DefinitionProvider implements vscode.DefinitionProvider {
  /**
   * Definition on an alias: the location of the `&name` anchor token (or of
   * the anchored node when the token cannot be located). Null when the
   * cursor is not on an alias or the anchor is missing.
   */
  public provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Location | null {
    if (!isComposeDocument(document)) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }
    const alias = aliasAtOffset(yamlDoc, document.offsetAt(position));
    if (!alias) {
      return null;
    }
    const node = collectAnchors(yamlDoc).get(alias.name);
    if (!node || !Array.isArray(node.range)) {
      return null;
    }
    // Land on the `&name` token when it can be found (the anchor token sits
    // before the node's range); otherwise on the anchored content itself.
    const text = document.getText();
    const tokenStart = anchorTokenStart(text, alias.name, node.range[0]);
    const start = tokenStart ?? node.range[0];
    const end =
      tokenStart !== null
        ? tokenStart + alias.name.length + 1
        : node.range[node.range.length - 1];
    return new vscode.Location(
      document.uri,
      rangeFromOffsets(document, start, end),
    );
  }
}

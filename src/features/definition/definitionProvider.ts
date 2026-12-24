/**
 * VS Code definition provider for compose documents:
 * - Go to Definition on a `*name` alias (including `<<: *name` merge keys)
 *   jumps to the `&name` anchor definition in the same document;
 * - Go to Definition on a cross-reference — a service name in `depends_on`,
 *   a network name under `networks`, a named-volume mount source, a
 *   config/secret name — jumps to the corresponding top-level key.
 *
 * Real compose files share service configuration through anchors and wire
 * services together through references, and Compose gives no navigation for
 * either. The AST work lives in @src/lib/yaml/yamlAnchors and
 * @src/lib/compose/composeRefs; the parsed documents come from the shared
 * per-document YAML AST cache.
 */
import * as vscode from "vscode";
import type * as YAML from "yaml";

import {
  aliasAtOffset,
  anchorTokenStart,
  collectAnchors,
} from "@src/lib/yaml/yamlAnchors";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { keyRangeAt, rangeFromOffsets } from "@src/lib/yaml/yamlAst";
import { REF_SECTIONS, refAtOffset } from "@src/lib/compose/composeRefs";
import { isComposeDocument } from "@src/lib/config";

export class DefinitionProvider implements vscode.DefinitionProvider {
  /**
   * Definition on an alias (the `&name` anchor token, or the anchored node
   * when the token cannot be located) or on a cross-reference (the target's
   * top-level key). Null when the cursor is on neither, or the target is
   * missing.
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
    const offset = document.offsetAt(position);
    const alias = aliasAtOffset(yamlDoc, offset);
    if (alias) {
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
    return this.composeRefLocation(document, yamlDoc, offset);
  }

  /**
   * Definition on a compose cross-reference: the range of the referenced
   * name's key in its top-level section (e.g. `db:` under `services:` for a
   * depends_on entry). Null when the cursor is not on a reference or the
   * name is not defined in this document.
   * @param document The document containing the YAML.
   * @param yamlDoc The parsed YAML document.
   * @param offset The cursor offset.
   * @returns The target location, or null.
   */
  private composeRefLocation(
    document: vscode.TextDocument,
    yamlDoc: YAML.Document.Parsed,
    offset: number,
  ): vscode.Location | null {
    const ref = refAtOffset(yamlDoc, offset);
    if (!ref) {
      return null;
    }
    const target = keyRangeAt(document, yamlDoc, [
      REF_SECTIONS[ref.kind],
      ref.name,
    ]);
    if (!target) {
      return null;
    }
    return new vscode.Location(document.uri, target);
  }
}

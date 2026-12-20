/**
 * VS Code hover provider: shows documentation for Compose keys and values,
 * plus the Compose merge tags (`!override`, `!reset`) when the cursor is on
 * one.
 *
 * Reuses the per-document YAML AST cache from @src/lib/yaml/yamlDocs (hovers
 * fire on every cursor move, so parsed documents are shared with completion
 * and symbols) and delegates the pure logic to @src/lib:
 * cursor path resolution (@src/lib/yaml/yamlPath), schema lookup
 * (@src/lib/schemaLookup), merge tag docs (@src/lib/yaml/yamlTags) and
 * Markdown rendering (@src/features/hover/hoverUtils). The active schema
 * comes from the SchemaProvider injected by extension.ts.
 */
import * as vscode from "vscode";

import { nodeAtOffset, pathAtOffset } from "@src/lib/yaml/yamlPath";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { composeMergeTag, mergeTagMarkdown } from "@src/lib/yaml/yamlTags";
import { lookupSchemaPath } from "@src/lib/schemaLookup";
import { buildHoverText } from "@src/features/hover/hoverUtils";
import { DEFAULT_SCHEMA_URL } from "@src/lib/constants";
import { getConfig, isComposeDocument } from "@src/lib/config";

import { SchemaProvider } from "@src/schema/schemaProvider";

export class HoverProvider implements vscode.HoverProvider {
  /**
   * @param schemaProvider Source of the active schema, injected by
   *   extension.ts instead of reaching the global singleton directly.
   */
  constructor(private readonly schemaProvider: SchemaProvider) {}

  /**
   * Hover provider: resolve the key path under the cursor, look it up in the
   * schema, and render path + description + type + allowed values as Markdown.
   * When the hovered node carries a Compose merge tag (`!override`,
   * `!reset`), its merge semantics are explained first (the tag token sits in
   * the key-to-value gap, outside the value's range, hence nodeAtOffset).
   */
  public provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Hover | null {
    const schema = this.schemaProvider.getSchema();
    if (!schema || !isComposeDocument(document)) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }
    const offset = document.offsetAt(position);

    // Merge tag hover: !override / !reset on the value under the cursor.
    const tag = composeMergeTag(nodeAtOffset(yamlDoc, offset)?.tag);
    const tagText = tag ? mergeTagMarkdown(tag) : null;

    const segments = pathAtOffset(yamlDoc, offset);
    const schemaText =
      segments && segments.length > 0
        ? buildHoverText(
            lookupSchemaPath(schema, segments),
            segments,
            schema,
            getConfig("schemaUrl", DEFAULT_SCHEMA_URL),
          )
        : null;

    const text =
      tagText && schemaText
        ? `${tagText}\n\n---\n\n${schemaText}`
        : (tagText ?? schemaText);
    if (!text) {
      return null;
    }
    const markdown = new vscode.MarkdownString(text);
    markdown.isTrusted = false;
    return new vscode.Hover(markdown);
  }
}

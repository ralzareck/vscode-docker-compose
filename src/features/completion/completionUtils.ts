/**
 * Utility functions for Completion Provider.
 */

import * as vscode from "vscode";

import { resolveRef, SchemaNode, SchemaRoot } from "@src/lib/schemaLookup";
import { getNodeTypes, getNodeDescription } from "@src/lib/nodeLookup";

/**
 * Build one key suggestion with documentation from the schema: expected
 * types as detail and the official description as documentation.
 * @param name The key name to suggest.
 * @param subSchema The schema of that key (may be a $ref).
 * @param schema The root of the schema document, used to resolve $refs.
 * @returns The completion item.
 */
export function keyItem(
  name: string,
  subSchema: unknown,
  schema: SchemaRoot,
): vscode.CompletionItem {
  const item = new vscode.CompletionItem(
    name,
    vscode.CompletionItemKind.Property,
  );
  // Accepting a key suggestion inserts the colon (and a space) right away,
  // ready for the value to be typed.
  item.insertText = `${name}: `;
  // resolveRef() returns null for falsy input, so non-object sub-schemas
  // simply yield no documentation.
  const node = resolveRef(subSchema as SchemaNode, schema);
  if (node) {
    const types = getNodeTypes(node, schema);
    if (types.length > 0) {
      item.detail = types.join(" | ");
    }
    const description = getNodeDescription(node);
    if (description) {
      item.documentation = description;
    }
  }
  return item;
}

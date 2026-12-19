/**
 * VS Code completion provider: schema-driven IntelliSense for Compose files.
 *
 * Reuses the hover infrastructure: the same document selector and the same
 * cached YAML ASTs (@src/lib/yaml/yamlDocs), and the same schema helpers
 * (@src/lib/yaml/yamlPath, @src/lib/schemaLookup, @src/lib/nodeLookup). Two
 * completion contexts are handled:
 *
 * - Key position (no `:` before the cursor): the schema node at the current
 *   path is resolved and its `properties` are suggested (plus simple
 *   `patternProperties` such as `x-` extension keys).
 * - Value position (a `key:` prefix on the line): the schema of that key is
 *   resolved and its allowed values are suggested (`enum`, the
 *   "Options include:" lists parsed by ./lib/nodeLookup, and true/false for
 *   boolean keys).
 */
import * as vscode from "vscode";
import * as YAML from "yaml";

import {
  REGEX_SPECIAL,
  KEY_LINE_PATTERN,
  PARTIAL_KEY_PATTERN,
} from "@src/features/completion/completionConstants";
import { keyItem } from "@src/features/completion/completionUtils";
import { PathSegments, pathAtOffset } from "@src/lib/yaml/yamlPath";
import {
  branchesOf,
  lookupSchemaPath,
  SchemaRoot,
} from "@src/lib/schemaLookup";
import { getNodeTypes, getNodeAllowedValues } from "@src/lib/nodeLookup";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { isComposeDocument } from "@src/lib/config";

import { SchemaProvider } from "@src/schema/schemaProvider";

export class CompletionItemProvider implements vscode.CompletionItemProvider {
  /**
   * @param schemaProvider Source of the active schema, injected by
   *   extension.ts instead of reaching the global singleton directly.
   */
  constructor(private readonly schemaProvider: SchemaProvider) {}

  /**
   * Completion provider entry point: decide between key and value position,
   * resolve the matching schema node and build the suggestion list. Returns
   * null when there is no schema, no parseable document or nothing to suggest
   * (VS Code then simply shows no completion popup).
   * @param document The document in which completion was requested.
   * @param position The cursor position.
   * @returns The completion items, or null when nothing can be suggested.
   */
  public provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.CompletionItem[] | null {
    const schema = this.schemaProvider.getSchema();
    if (!schema || !isComposeDocument(document)) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }

    const text = document.getText();
    const offset = document.offsetAt(position);

    // Everything from the start of the line to the cursor decides between the
    // two completion contexts.
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    const prefix = text.slice(lineStart, offset);

    // Inside a comment: no suggestions.
    if (prefix.trimStart().startsWith("#")) {
      return null;
    }

    if (prefix.includes(":")) {
      return this.valueCompletions(schema, yamlDoc, text, lineStart);
    }
    return this.keyCompletions(schema, yamlDoc, offset, prefix);
  }

  /**
   * Value-position completions: find the key the value belongs to, resolve its
   * schema and suggest the allowed values (enum / "Options include:" list /
   * boolean literals).
   * @param schema The root of the schema document.
   * @param yamlDoc The parsed YAML document.
   * @param text The full document text.
   * @param lineStart Offset of the start of the current line.
   * @returns The completion items, or null when nothing can be suggested.
   */
  private valueCompletions(
    schema: SchemaRoot,
    yamlDoc: YAML.Document.Parsed,
    text: string,
    lineStart: number,
  ): vscode.CompletionItem[] | null {
    const nextNewline = text.indexOf("\n", lineStart);
    const lineText = text.slice(
      lineStart,
      nextNewline === -1 ? undefined : nextNewline,
    );
    const keyMatch = lineText.match(KEY_LINE_PATTERN);
    if (!keyMatch) {
      return null;
    }
    const key = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3];

    // Resolve the schema of the key: an offset inside the key makes
    // pathAtOffset return the path INCLUDING the key.
    const keyOffset = lineStart + keyMatch[0].indexOf(key);
    const segments = pathAtOffset(yamlDoc, keyOffset);
    if (!segments || segments.length === 0) {
      return null;
    }
    const node = lookupSchemaPath(schema, segments);
    if (!node) {
      return null;
    }

    const items: vscode.CompletionItem[] = [];
    for (const value of getNodeAllowedValues(node)) {
      items.push(
        new vscode.CompletionItem(
          String(value),
          vscode.CompletionItemKind.EnumMember,
        ),
      );
    }
    // Boolean keys are often schema-typed ["boolean", "string"]: suggest the
    // literals in addition to any string enum values.
    if (getNodeTypes(node, schema).includes("boolean")) {
      for (const value of ["true", "false"]) {
        items.push(
          new vscode.CompletionItem(value, vscode.CompletionItemKind.Value),
        );
      }
    }
    return items.length > 0 ? items : null;
  }

  /**
   * Key-position completions: resolve the schema of the map the cursor is
   * typing in and suggest its sibling keys.
   * @param schema The root of the schema document.
   * @param yamlDoc The parsed YAML document.
   * @param offset Cursor offset in the document.
   * @param prefix Text of the current line up to the cursor.
   * @returns The completion items, or null when nothing can be suggested.
   */
  private keyCompletions(
    schema: SchemaRoot,
    yamlDoc: YAML.Document.Parsed,
    offset: number,
    prefix: string,
  ): vscode.CompletionItem[] | null {
    // pathAtOffset includes the key under the cursor as the last segment: drop
    // that segment so the lookup targets the PARENT map. While a key is being
    // typed the parse is unreliable: without a colon yet the word may simply be
    // absent from the AST, and BETWEEN other keys the word gets merged with the
    // following lines into one bogus key (e.g. typing "re" before "ports:")
    // both cases are covered by dropping the last segment when it starts with
    // the partial word (or when there is no partial word on a blank line).
    const partialMatch = prefix.match(PARTIAL_KEY_PATTERN);
    const partial = partialMatch ? partialMatch[0] : "";
    let segments: PathSegments = pathAtOffset(yamlDoc, offset) ?? [];
    const last = segments[segments.length - 1];
    if (
      segments.length > 0 &&
      (partial === "" || (typeof last === "string" && last.startsWith(partial)))
    ) {
      segments = segments.slice(0, -1);
    }

    // Last resort for parse states the AST cannot represent: walk up the path
    // until a resolvable level is found, so suggestions degrade gracefully to
    // the keys of the nearest enclosing mapping instead of disappearing.
    let node = lookupSchemaPath(schema, segments);
    while (!node && segments.length > 0) {
      segments = segments.slice(0, -1);
      node = lookupSchemaPath(schema, segments);
    }
    if (!node) {
      return null;
    }

    const items: vscode.CompletionItem[] = [];
    const seen = new Set<string>();
    for (const branch of branchesOf(node, schema)) {
      const properties: unknown = branch.properties;
      if (
        properties &&
        typeof properties === "object" &&
        !Array.isArray(properties)
      ) {
        for (const [name, subSchema] of Object.entries(
          properties as SchemaRoot,
        )) {
          if (seen.has(name)) {
            continue;
          }
          seen.add(name);
          items.push(keyItem(name, subSchema, schema));
        }
      }
      const patterns: unknown = branch.patternProperties;
      if (
        patterns &&
        typeof patterns === "object" &&
        !Array.isArray(patterns)
      ) {
        for (const pattern of Object.keys(patterns)) {
          // Only suggest pattern keys that are (mostly) literal, like `^x-`.
          const literal = pattern.replace(/^\^/, "").replace(/\$$/, "");
          if (!literal || seen.has(literal) || REGEX_SPECIAL.test(literal)) {
            continue;
          }
          seen.add(literal);
          const item = new vscode.CompletionItem(
            literal,
            vscode.CompletionItemKind.Keyword,
          );
          item.detail = `pattern property (${pattern})`;
          item.insertText = `${literal}: `;
          items.push(item);
        }
      }
    }
    return items.length > 0 ? items : null;
  }
}

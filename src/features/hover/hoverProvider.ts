/**
 * VS Code hover provider: shows documentation for Compose keys and values.
 *
 * Owns the per-document YAML AST cache (hovers fire on every cursor move,
 * so parsed documents are reused) and delegates the pure logic to @src/lib:
 * cursor path resolution (@src/lib/yaml/yamlPath), schema lookup
 * (@src/lib/schemaLookup) and Markdown rendering (@src/features/hover/hoverUtils).
 * The active schema comes from the SchemaProvider injected by extension.ts.
 */
import * as vscode from "vscode";

import { pathAtOffset } from "@src/lib/yaml/yamlPath";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";
import { lookupSchemaPath } from "@src/lib/schemaLookup";
import { buildHoverText } from "@src/features/hover/hoverUtils";
import {
  COMPOSE_FILE_GLOBS,
  COMPOSE_YML_GLOBS,
  DEFAULT_SCHEMA_URL,
} from "@src/lib/constants";
import { getConfig, isComposeDocument } from "@src/lib/config";

import { SchemaProvider } from "@src/schema/schemaProvider";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

/**
 * Document selector for the hover and completion providers: dedicated-language
 * files plus plain-yaml files whose names match the compose patterns (see
 * COMPOSE_FILE_GLOBS). The `.yml` globs are always listed because a selector
 * is fixed at activation, while the `includeYml` setting can change at any
 * time: the providers re-check isComposeDocument() on every request.
 */
export function composeSelector(): vscode.DocumentSelector {
  logger.info(
    `Documents selected: ${JSON.stringify([...COMPOSE_FILE_GLOBS, ...COMPOSE_YML_GLOBS])}`,
  );
  return [
    { language: "docker-compose" },
    ...[...COMPOSE_FILE_GLOBS, ...COMPOSE_YML_GLOBS].map((pattern) => ({
      language: "yaml",
      pattern,
    })),
  ];
}

export class HoverProvider implements vscode.HoverProvider {
  /**
   * @param schemaProvider Source of the active schema, injected by
   *   extension.ts instead of reaching the global singleton directly.
   */
  constructor(private readonly schemaProvider: SchemaProvider) {}

  /**
   * Hover provider: resolve the key path under the cursor, look it up in the
   * schema, and render path + description + type + allowed values as Markdown.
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
    const segments = pathAtOffset(yamlDoc, document.offsetAt(position));
    if (!segments || segments.length === 0) {
      return null;
    }
    const sourceUrl = getConfig("schemaUrl", DEFAULT_SCHEMA_URL);
    const text = buildHoverText(
      lookupSchemaPath(schema, segments),
      segments,
      schema,
      sourceUrl,
    );
    if (!text) {
      return null;
    }
    const markdown = new vscode.MarkdownString(text);
    markdown.isTrusted = false;
    return new vscode.Hover(markdown);
  }
}

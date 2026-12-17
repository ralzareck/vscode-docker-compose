/**
 * Rendering the hover Markdown for a resolved schema node: title, description,
 * type, allowed values and source link. The description / type / allowed
 * values themselves are extracted in ./nodeLookup. Pure logic; debug logging
 * goes through ./logging (the only vscode dependency, via the output channel).
 */
import { DEFAULT_SCHEMA_URL } from "@src/lib/constants";
import { PathSegments } from "@src/lib/yaml/yamlPath";
import { SchemaNode, SchemaRoot } from "@src/lib/schemaLookup";
import {
  getNodeTypes,
  getNodeDescription,
  getNodeAllowedValues,
} from "@src/lib/nodeLookup";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

/**
 * Render a resolved schema node as hover Markdown: the key name, the official
 * description, the expected type, the allowed values and a link to the
 * schema. Returns null only when there is no schema node.
 * @param schemaNode Complete schema of the object visualized.
 * @param segments The full path segments to the node, including numeric indices for sequence items.
 * @param root Root of the schema document, used to resolve `$ref` branches.
 * @param sourceUrl URL of the schema, shown as the hover's source link.
 * @returns A Markdown string representing the hover text, or null if there is no schema node.
 */
export function buildHoverText(
  schemaNode: SchemaNode,
  segments: PathSegments,
  root: SchemaRoot,
  sourceUrl: string = DEFAULT_SCHEMA_URL,
): string | null {
  if (!schemaNode) {
    return null;
  }

  const lines: string[] = [];
  // An all-numeric path (hovering a sequence item itself) has no string
  // segment to show as title.
  const displayPath = segments.filter((s) => typeof s === "string");
  const title: string | undefined = displayPath[displayPath.length - 1];
  if (title !== undefined) {
    lines.push(`**\`${title}\`**`);
  }
  // getNodeDescription() already truncates.
  const description = getNodeDescription(schemaNode);
  if (description) {
    lines.push(description);
  }
  const types = getNodeTypes(schemaNode, root);
  if (types.length > 0) {
    lines.push(`*Type*: ${types.map((v) => "`" + v + "`").join(" | ")}`);
  }
  const values = getNodeAllowedValues(schemaNode);
  if (values.length > 0) {
    lines.push(
      `*Allowed values*: ${values.map((v) => "`" + v + "`").join(", ")}`,
    );
  }
  lines.push(`*Source*: [compose-spec.json](${sourceUrl})`);

  // Per-hover trace at DEBUG level only; the payload (a serialized schema
  // node) is only built when DEBUG is actually enabled.
  logger.debug(
    `buildHoverText[${title ?? ""}]: ${lines.join(" / ")} | schemaNode=${JSON.stringify(schemaNode)}`,
  );
  return lines.join("\n\n");
}

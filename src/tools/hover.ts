/**
 * Rendering the hover text for a resolved schema node: extracts the
 * description, type and allowed values and renders them as Markdown. Pure
 * logic; debug logging goes through ./logging (the only vscode dependency,
 * via the output channel).
 */
import { DEFAULT_SCHEMA_URL } from './constants';
import { log, shouldLog } from './logging';
import { PathSegments } from './yamlPath';
import { SchemaNode, getNodeTypes } from './schemaLookup';

/** Longest schema description shown in a hover, in characters. */
const MAX_DESCRIPTION_LENGTH = 800;
/**
 * The compose-spec schema appends " Options include: 'a', 'b'." to some
 * descriptions; group 1 is the plain description, group 2 the value list.
 * The `s` flag lets the pattern span the line breaks of multi-line
 * descriptions in the schema.
 */
const OPTIONS_INCLUDE_PATTERN = /^(.+) Options include: (.+?)\.$/s;

/**
 * Trim a description to `max` characters, ending truncated text with an ellipsis.
 * @param text The text to truncate.
 * @param max The maximum length of the returned string.
 * @returns The truncated string, or the original string if it is within the limit.
 */
function truncate(text: unknown, max = MAX_DESCRIPTION_LENGTH): string {
  const clean = String(text).trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}

/**
 * This function extracts the description from a schema node, if available.
 * @param schemaNode Complete schema of the object visualized.
 * @returns The extracted description or an empty string.
 */
export function getNodeDescription(schemaNode: Record<string, any>): string {
  if (!schemaNode.description) {
    return '';
  }
  const descMatch = String(schemaNode.description).match(OPTIONS_INCLUDE_PATTERN);
  return truncate(descMatch ? descMatch[1] : schemaNode.description);
}

/**
 * This function extracts the allowed values from a schema node, if available.
 * It checks for the `enum` property and uses it to populate the allowed values.
 * If the `enum` property is not defined, it checks for a description with a list of options.
 * @param schemaNode Complete schema of the object visualized.
 * @returns An array of allowed values for the schema node, or an empty array if no allowed values are defined.
 */
export function getNodeAllowedValues(schemaNode: Record<string, any>): Array<string> {
  if (Array.isArray(schemaNode.enum) && schemaNode.enum.length > 0) {
    return [...schemaNode.enum];
  }
  const descMatch = schemaNode.description
    ? String(schemaNode.description).match(OPTIONS_INCLUDE_PATTERN)
    : null;
  if (!descMatch) {
    return [];
  }
  return descMatch[2].split(',').map((s: string) => s.trim().replace(/^(and )?'|'$/g, ''));
}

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
  root: Record<string, any>,
  sourceUrl: string = DEFAULT_SCHEMA_URL
): string | null {
  if (!schemaNode) {
    return null;
  }

  const lines: string[] = [];
  // An all-numeric path (hovering a sequence item itself) has no string
  // segment to show as title.
  const displayPath = segments.filter(s => typeof s === 'string');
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
    lines.push(`*Type*: ${types.map(v => '`' + v + '`').join(' | ')}`);
  }
  const values = getNodeAllowedValues(schemaNode);
  if (values.length > 0) {
    lines.push(`*Allowed values*: ${values.map(v => '`' + v + '`').join(', ')}`);
  }
  lines.push(`*Source*: [compose-spec.json](${sourceUrl})`);

  // Per-hover trace at DEBUG level only; the payload (a serialized schema
  // node) is only built when DEBUG is actually enabled.
  if (shouldLog('DEBUG')) {
    log(`buildHoverText[${title ?? ''}]: ${lines.join(' / ')} | schemaNode=${JSON.stringify(schemaNode)}`, 'DEBUG');
  }
  return lines.join('\n\n');
}

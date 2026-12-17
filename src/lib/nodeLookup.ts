/**
 * Extracting documentation from a single schema node: its official
 * description (trimmed of the "Options include:" suffix), its types
 * (`$ref` branches resolved against the schema root) and its allowed values
 * (the `enum`, or the list parsed out of an "Options include:" description).
 * Pure logic, no vscode dependency; the Markdown assembly lives in ./hover.
 */
import { resolveRef, SchemaRoot } from "@src/lib/schemaLookup";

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
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + "…";
}

/**
 * This function extracts the description from a schema node, if available.
 * @param schemaNode Complete schema of the object visualized.
 * @returns The extracted description or an empty string.
 */
export function getNodeDescription(schemaNode: SchemaRoot): string {
  if (!schemaNode.description) {
    return "";
  }
  const descMatch = String(schemaNode.description).match(
    OPTIONS_INCLUDE_PATTERN,
  );
  return truncate(descMatch ? descMatch[1] : schemaNode.description);
}

/**
 * This function extracts the allowed values from a schema node, if available.
 * It checks for the `enum` property and uses it to populate the allowed values.
 * If the `enum` property is not defined, it checks for a description with a list of options.
 * @param schemaNode Complete schema of the object visualized.
 * @returns An array of allowed values for the schema node, or an empty array if no allowed values are defined.
 */
export function getNodeAllowedValues(schemaNode: SchemaRoot): Array<string> {
  const enumValues: unknown = schemaNode.enum;
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    return enumValues.map((value) => String(value));
  }
  const descMatch = schemaNode.description
    ? String(schemaNode.description).match(OPTIONS_INCLUDE_PATTERN)
    : null;
  if (!descMatch) {
    return [];
  }
  return descMatch[2]
    .split(",")
    .map((s: string) => s.trim().replace(/^(and )?'|'$/g, ""));
}

/**
 * This function extracts the types from a schema node, if available.
 * It uses the `type` property of the schema node, which can be a string or an array of strings.
 * If the `type` property is not defined, it checks for `oneOf` and collects the types from each branch,
 * resolving `$ref` branches against the schema root. The result is always a flat array of
 * unique type names.
 * @param schemaNode Complete schema of the object visualized.
 * @param root Root of the schema document, used to resolve `$ref` branches.
 * @returns An array of types for the schema node, or an empty array if no type is defined.
 */
export function getNodeTypes(
  schemaNode: SchemaRoot,
  root: SchemaRoot,
): Array<string> {
  const types: Array<string> = [];
  const push = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(push);
    } else if (typeof value === "string" && !types.includes(value)) {
      types.push(value);
    }
  };

  if (schemaNode.type) {
    push(schemaNode.type);
  } else if (schemaNode.oneOf) {
    const oneOf: unknown = schemaNode.oneOf;
    if (Array.isArray(oneOf)) {
      for (const branch of oneOf) {
        push(resolveRef(branch as SchemaRoot, root)?.type);
      }
    }
  }

  return types;
}

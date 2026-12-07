/**
 * Schema-hover logic for Docker Compose files.
 *
 * The schema-walking logic itself is pure so it can be unit-tested directly:
 * it walks the YAML AST produced by the `yaml` package to find the key path
 * under the cursor, resolves that path inside the compose-spec JSON schema
 * (following $ref, allOf/oneOf/anyOf, patternProperties and list items), and
 * renders the resulting documentation as Markdown. Debug logging goes
 * through ./logging (the only vscode dependency, via the output channel).
 */
import * as vscode from 'vscode';
import { YAMLMap, YAMLSeq } from 'yaml';

import { DEFAULT_SCHEMA_URL } from './constants';
import { log, shouldLog } from './logging';

/** Longest schema description shown in a hover, in characters. */
const MAX_DESCRIPTION_LENGTH = 800;
/** Guard against infinite $ref / composition loops in (faulty) schemas. */
const MAX_SCHEMA_DEPTH = 25;

/** A JSON-schema (sub)tree; intentionally loose since the spec schema is arbitrary. */
type SchemaNode = Record<string, any> | null | undefined;

/** Path segments identifying a node: map keys as strings, sequence items as indices. */
export type PathSegments = Array<string | number>;

/** 
 * True when the node's [start, end] source range contains the offset. 
 * @param node The node to check.
 * @param offset The offset to check.
 * @returns True if the offset is within the node's range.
 */
function inRange(node: any, offset: number): boolean {
  return Array.isArray(node?.range) && offset >= node.range[0] && offset <= node.range[node.range.length - 1];
}

/** 
 * String value of a YAML key node (falls back to its raw source). 
 * @param key The YAML key node.
 * @returns The string value or null.
 */
function keyValue(key: any): string | null {
  if (!key) {
    return null;
  }
  return key.value !== null && key.value !== undefined ? String(key.value) : key.source;
}

/**
 * Walk the YAML AST from the root down to the node containing `offset` and
 * return its path as an array of segments: map keys as strings, sequence
 * items as numeric indices (e.g. ['services', 'web', 'ports', 0]). Hovering
 * a key returns the path INCLUDING that key, so `image` under services.web
 * resolves to services.web.image.
 * @param yamlDoc The parsed YAML document.
 * @param offset The offset to find the path for.
 * @returns The path segments or null if the offset is outside the document.
 */
export function pathAtOffset(yamlDoc: any, offset: number): PathSegments | null {
  const path: PathSegments = [];
  let node = yamlDoc.contents;
  if (!node || !inRange(node, offset)) {
    return null;
  }
  let guard = 0;
  while (node && guard++ < 200) {
    if (node instanceof YAMLMap) {
      let descended = false;
      for (const pair of node.items) {
        // Offset sits on the key itself: the key is the last path segment.
        if (pair.key && inRange(pair.key, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          return path;
        }
        if (pair.value && inRange(pair.value, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          node = pair.value;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else if (node instanceof YAMLSeq) {
      let descended = false;
      for (let i = 0; i < node.items.length; i++) {
        const item = node.items[i];
        if (item && inRange(item, offset)) {
          path.push(i);
          node = item;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else {
      // Scalar: nothing left to descend into.
      return path;
    }
  }
  return path;
}

/**
 * Follow local $ref pointers ("#/...") starting from the schema ROOT until a
 * non-$ref node is reached. JSON Pointer escape sequences (~0 for ~, ~1 for
 * /) are unescaped; depth-limited to guard against reference cycles.
 * @param node The schema node to resolve.
 * @param root The root of the schema document.
 * @param depth The current recursion depth (for cycle detection).
 * @returns The resolved schema node or null if it cannot be resolved.
 */
export function resolveRef(node: SchemaNode, root: Record<string, any>, depth = 0): SchemaNode {
  while (node && typeof node.$ref === 'string' && node.$ref.startsWith('#/') && depth < MAX_SCHEMA_DEPTH) {
    let target: any = root;
    for (const raw of (node.$ref as string).slice(2).split('/')) {
      const segment = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      target = target ? target[segment] : undefined;
    }
    node = target;
    depth++;
  }
  return node || null;
}

/**
 * Flatten every concrete branch reachable from a schema node by expanding
 * allOf/oneOf/anyOf compositions (recursively, resolving $refs along the
 * way). Deduplicates already-visited nodes and is depth-limited, so cyclic
 * schemas terminate.
 * @param node The schema node to expand.
 * @param root The root of the schema document.
 * @param depth The current recursion depth (for cycle detection).
 * @returns An array of all reachable schema nodes.
 */
export function branchesOf(node: SchemaNode, root: Record<string, any>, depth = 0): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const walk = (current: SchemaNode, d: number): void => {
    const resolved = resolveRef(current, root);
    if (!resolved || d > MAX_SCHEMA_DEPTH || out.includes(resolved)) {
      return;
    }
    out.push(resolved);
    for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
      if (Array.isArray(resolved[key])) {
        for (const branch of resolved[key]) {
          walk(branch, d + 1);
        }
      }
    }
  };
  walk(node, depth);
  return out;
}

/**
 * Find the schema of a string key across all composition branches: exact
 * `properties` match first, then `patternProperties` (regex match), then a
 * schema-valued `additionalProperties` fallback (covers x- extension keys).
 * @param branches The array of schema branches to search.
 * @param segment The string segment to match.
 * @returns The matching schema node or null if not found.
 */
function matchProperty(branches: Record<string, any>[], segment: string): SchemaNode {
  for (const branch of branches) {
    if (branch.properties && Object.prototype.hasOwnProperty.call(branch.properties, segment)) {
      return branch.properties[segment];
    }
    for (const [pattern, subSchema] of Object.entries<any>(branch.patternProperties ?? {})) {
      try {
        if (new RegExp(pattern).test(segment)) {
          return subSchema;
        }
      } catch {
        /* invalid pattern in schema - ignore */
      }
    }
  }
  for (const branch of branches) {
    if (branch.additionalProperties && typeof branch.additionalProperties === 'object') {
      return branch.additionalProperties;
    }
  }
  return null;
}

/**
 * Resolve a document path (from pathAtOffset) against the schema.
 *
 * - Numeric segment: descend into the array `items` schema.
 * - String segment: match against `properties` / `patternProperties` /
 *   `additionalProperties` across all composition branches.
 * Returns null when the path has no schema counterpart.
 * @param schema The root of the schema document.
 * @param segments The path segments to resolve.
 * @returns The resolved schema node or null if not found.
 */
export function lookupSchemaPath(schema: Record<string, any>, segments: PathSegments): SchemaNode {
  let node: any = schema;
  for (const segment of segments) {
    if (typeof segment === 'number') {
      const resolved = resolveRef(node, schema);
      if (!resolved || !resolved.items) {
        return null;
      }
      node = resolved.items;
      continue;
    }
    const next = matchProperty(branchesOf(node, schema), segment);
    if (!next) {
      return null;
    }
    node = next;
  }
  return resolveRef(node, schema);
}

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
 * This function extracts the string path segments from a list of path components.
 * @param segments The full path segments to the node, including numeric indices for sequence items.
 * @returns An array of string segments representing the path to the node, excluding numeric indices.
 */
function getNodePath(segments: PathSegments): Array<string> {
  return segments.filter(s => typeof s === 'string');
}

/**
 * This function extracts the description from a schema node, if available.
 * @param schemaNode Complete schema of the object visualized.
 * @returns The extracted description or an empty string.
 */
export function getNodeDescription(schemaNode: Record<string, any>): string {
  let description: string = '';

  if (schemaNode.description) {
    // The `s` flag lets the pattern span the line breaks of multi-line
    // descriptions in the schema.
    const descMatch = String(schemaNode.description).match(/^(.+) Options include: .+\.$/s);
    if (descMatch) {
      description = truncate(descMatch[1]);
    } else {
      description = truncate(schemaNode.description);
    }
  }

  return description;
}

/**
 * This function extracts the types from a schema node, if available. 
 * It uses the `type` property of the schema node, which can be a string or an array of strings.
 * If the `type` property is not defined, it checks for `oneOf` and collects the types from each branch,
 * resolving `$ref` branches when the schema root is provided. The result is always a flat array of
 * unique type names.
 * @param schemaNode Complete schema of the object visualized.
 * @param root Optional root of the schema document, used to resolve `$ref` branches.
 * @returns An array of types for the schema node, or an empty array if no type is defined.
 */
export function getNodeTypes(schemaNode: Record<string, any>, root?: Record<string, any>): Array<string> {
  const types: Array<string> = [];
  const push = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(push);
    } else if (typeof value === 'string' && !types.includes(value)) {
      types.push(value);
    }
  };

  if (schemaNode.type) {
    push(schemaNode.type);
  } else if (schemaNode.oneOf) {
    for (const branch of schemaNode.oneOf) {
      const resolved = root ? resolveRef(branch, root) : branch;
      push(resolved?.type);
    }
  }

  return types;
}

/**
 * This function extracts the allowed values from a schema node, if available.
 * It checks for the `enum` property and uses it to populate the allowed values.
 * If the `enum` property is not defined, it checks for a description with a list of options.
 * @param schemaNode Complete schema of the object visualized.
 * @returns An array of allowed values for the schema node, or an empty array if no allowed values are defined.
 */
export function getNodeAllowedValues(schemaNode: Record<string, any>): Array<string> {
  let allowed: Array<string> = new Array();
  
  if (Array.isArray(schemaNode.enum) && schemaNode.enum.length > 0) {
    allowed.push(...schemaNode.enum);
  } else if (schemaNode.description) {
    // The `s` flag lets the pattern span the line breaks of multi-line
    // descriptions in the schema.
    const descMatch = String(schemaNode.description).match(/^.+ Options include: (.+?)\.$/s);
    if (descMatch) {
      allowed.push(...descMatch[1].split(',').map((s: string) => s.trim().replace(/^(and )?'|'$/g, '')));
    }
  }

  return allowed;
}

/**
 * Render a resolved schema node as hover Markdown: the dotted document path,
 * the official description, the expected type and the allowed values (from
 * `enum`, or `const`/single-value `enum` branches of oneOf/anyOf). Returns
 * null when there is nothing meaningful to show.
 * @param schemaNode Complete schema of the object visualized.
 * @param segments The full path segments to the node, including numeric indices for sequence items.
 * @returns A Markdown string representing the hover text, or null if there is nothing to show.
 */
export function buildHoverText(schemaNode: SchemaNode, segments: PathSegments, root?: Record<string, any>): string | null {
  if (!schemaNode) {
    return null;
  }
  // Building the DEBUG payload serializes (potentially large) schema nodes:
  // skip it entirely unless DEBUG is actually enabled.
  if (shouldLog('DEBUG')) {
    log(`buildHoverText: schemaNode=${JSON.stringify(schemaNode)}`, 'DEBUG');
  }

  const lines: string[] = [];
  const logLines: string[] = [];

  const displayPath = getNodePath(segments);
  const title = displayPath[displayPath.length - 1];
  // An all-numeric path (hovering a sequence item itself) has no string
  // segment to show as title.
  if (title !== undefined) {
    logLines.push(`displayPath=${JSON.stringify(displayPath)}`)
    lines.push(`**\`${title}\`**`);
  }

  const description = getNodeDescription(schemaNode);
  if (description) {
    logLines.push(`description=${description}`)
    lines.push(truncate(description));
  }

  const types = getNodeTypes(schemaNode, root);
  if (types.length > 0) {
    logLines.push(`types=${JSON.stringify(types)}`)
    lines.push(`*Type*: ${types.map(v => '`' + v + '`').join(' | ')}`);
  }

  const values = getNodeAllowedValues(schemaNode);
  if (values.length > 0) {
    logLines.push(`values=${JSON.stringify(values)}`)
    lines.push(`*Allowed values*: ${values.map(v => '`' + v + '`').join(', ')}`);
  }
  
  const url: string = vscode.workspace
      .getConfiguration('dockerComposeSyntax')
      .get('schemaUrl', DEFAULT_SCHEMA_URL);

  lines.push(`*Source*: [compose-spec.json](${url})`);

  // Per-hover trace at DEBUG level only: an INFO line on every cursor move
  // would flood the output channel.
  if (shouldLog('DEBUG')) {
    log(`buildHoverText[${title ?? ''}]: ${logLines.join(', ')}`, 'DEBUG');
  }
  return lines.length > 0 ? lines.join('\n\n') : null;
}

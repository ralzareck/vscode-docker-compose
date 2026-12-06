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
import { log } from './logging';

/** Longest schema description shown in a hover, in characters. */
const MAX_DESCRIPTION_LENGTH = 800;
/** Guard against infinite $ref / composition loops in (faulty) schemas. */
const MAX_SCHEMA_DEPTH = 25;

/** A JSON-schema (sub)tree; intentionally loose since the spec schema is arbitrary. */
type SchemaNode = Record<string, any> | null | undefined;

/** Path segments identifying a node: map keys as strings, sequence items as indices. */
export type PathSegments = Array<string | number>;

/** True when the node's [start, end] source range contains the offset. */
function inRange(node: any, offset: number): boolean {
  return Array.isArray(node?.range) && offset >= node.range[0] && offset <= node.range[node.range.length - 1];
}

/** String value of a YAML key node (falls back to its raw source). */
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
 */
function resolveRef(node: SchemaNode, root: Record<string, any>, depth = 0): SchemaNode {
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
 */
function branchesOf(node: SchemaNode, root: Record<string, any>, depth = 0): Record<string, any>[] {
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

/** Trim a description to `max` characters, ending truncated text with an ellipsis. */
function truncate(text: unknown, max = MAX_DESCRIPTION_LENGTH): string {
  const clean = String(text).trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}

/**
 * Allowed values of a schema node: from `enum`, or from the `const` /
 * single-value `enum` branches of a oneOf/anyOf composition. Empty when the
 * schema defines none.
 */
function allowedValues(schemaNode: Record<string, any>): unknown[] {
  if (Array.isArray(schemaNode.enum) && schemaNode.enum.length > 0) {
    return schemaNode.enum;
  }
  const options: unknown[] = [];
  for (const branch of schemaNode.oneOf || schemaNode.anyOf || []) {
    if (branch && branch.const !== undefined) {
      options.push(branch.const);
    } else if (branch && branch.enum && branch.enum.length === 1) {
      options.push(branch.enum[0]);
    }
  }
  return options;
}

/**
 * Render a resolved schema node as hover Markdown: the dotted document path,
 * the official description, the expected type and the allowed values (from
 * `enum`, or `const`/single-value `enum` branches of oneOf/anyOf). Returns
 * null when there is nothing meaningful to show.
 */
export function buildHoverText(schemaNode: SchemaNode, segments: PathSegments): string | null {
  if (!schemaNode) {
    return null;
  }
  log(`buildHoverText: segments=${JSON.stringify(segments)}`, 'DEBUG');

  const lines: string[] = [];
  const displayName = segments.filter(s => typeof s === 'string').at(-1);
  if (displayName) {
    log(`buildHoverText: displayName=${JSON.stringify(displayName)}`, 'INFO');
    lines.push(`**\`${displayName}\`**`);
  }
  if (schemaNode.description) {
    log(`buildHoverText: description=${truncate(schemaNode.description)}`, 'INFO');
    lines.push(truncate(schemaNode.description));
  }
  if (schemaNode.type) {
    log(`buildHoverText: type=${JSON.stringify(schemaNode.type)}`, 'INFO');
    const type = Array.isArray(schemaNode.type) ? schemaNode.type.join(' | ') : schemaNode.type;
    lines.push(`*Type*: \`${type}\``);
  }
  const values = allowedValues(schemaNode);
  if (values.length > 0) {
    log(`buildHoverText: values=${JSON.stringify(values)}`, 'INFO');
    lines.push(`*Allowed values*: ${values.map(v => '`' + v + '`').join(', ')}`);
  }
  return lines.length > 0 ? lines.join('\n\n') : null;
}

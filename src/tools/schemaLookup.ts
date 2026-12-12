/**
 * Resolving a document key path (from ./yamlPath) inside the compose-spec
 * JSON schema: $ref following, allOf/oneOf/anyOf expansion and property
 * matching. Pure logic, no vscode dependency.
 */

/** Guard against infinite $ref / composition loops in (faulty) schemas. */
const MAX_SCHEMA_DEPTH = 25;

/** A JSON-schema (sub)tree; intentionally loose since the spec schema is arbitrary. */
export type SchemaNode = Record<string, any> | null | undefined;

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
export function lookupSchemaPath(schema: Record<string, any>, segments: Array<string | number>): SchemaNode {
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
 * This function extracts the types from a schema node, if available.
 * It uses the `type` property of the schema node, which can be a string or an array of strings.
 * If the `type` property is not defined, it checks for `oneOf` and collects the types from each branch,
 * resolving `$ref` branches against the schema root. The result is always a flat array of
 * unique type names.
 * @param schemaNode Complete schema of the object visualized.
 * @param root Root of the schema document, used to resolve `$ref` branches.
 * @returns An array of types for the schema node, or an empty array if no type is defined.
 */
export function getNodeTypes(schemaNode: Record<string, any>, root: Record<string, any>): Array<string> {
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
      push(resolveRef(branch, root)?.type);
    }
  }

  return types;
}

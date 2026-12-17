/**
 * Resolving a document key path (from ./yamlPath) inside the compose-spec
 * JSON schema: $ref following, allOf/oneOf/anyOf expansion and property
 * matching. Pure logic, no vscode dependency.
 */

/** Guard against infinite $ref / composition loops in (faulty) schemas. */
const MAX_SCHEMA_DEPTH = 25;
/**
 * The root of a JSON-schema document: an object whose properties are
 * arbitrary JSON values (JSON.parse output of compose-spec.json).
 */
export type SchemaRoot = Record<string, unknown>;
/** A JSON-schema (sub)tree; property access is guarded at the use sites. */
export type SchemaNode = SchemaRoot | null | undefined;

/**
 * The value at an unknown schema property, kept only when JSON.parse could
 * have produced it (anything but null/undefined — scalars included, so a
 * $ref resolving to a scalar keeps the original behaviour).
 * @param value The unknown property value.
 * @returns The value as a schema node, or undefined.
 */
function asSchemaNode(value: unknown): SchemaNode {
  return value !== null && value !== undefined
    ? (value as SchemaNode)
    : undefined;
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
export function resolveRef(
  node: SchemaNode,
  root: SchemaRoot,
  depth = 0,
): SchemaNode {
  while (node && depth < MAX_SCHEMA_DEPTH) {
    const ref = node.$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/")) {
      break;
    }
    let target: SchemaNode = root;
    for (const raw of ref.slice(2).split("/")) {
      const segment = raw.replace(/~1/g, "/").replace(/~0/g, "~");
      target = target ? asSchemaNode(target[segment]) : undefined;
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
export function branchesOf(
  node: SchemaNode,
  root: SchemaRoot,
  depth = 0,
): SchemaRoot[] {
  const out: SchemaRoot[] = [];
  const walk = (current: SchemaNode, d: number): void => {
    const resolved = resolveRef(current, root);
    if (!resolved || d > MAX_SCHEMA_DEPTH || out.includes(resolved)) {
      return;
    }
    out.push(resolved);
    for (const key of ["allOf", "oneOf", "anyOf"] as const) {
      const composed: unknown = resolved[key];
      if (Array.isArray(composed)) {
        for (const branch of composed) {
          walk(asSchemaNode(branch), d + 1);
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
function matchProperty(branches: SchemaRoot[], segment: string): SchemaNode {
  for (const branch of branches) {
    const properties: unknown = branch.properties;
    if (
      properties &&
      typeof properties === "object" &&
      !Array.isArray(properties) &&
      Object.prototype.hasOwnProperty.call(properties, segment)
    ) {
      return asSchemaNode((properties as SchemaRoot)[segment]);
    }
    const patterns: unknown = branch.patternProperties;
    if (patterns && typeof patterns === "object" && !Array.isArray(patterns)) {
      for (const [pattern, subSchema] of Object.entries(
        patterns as SchemaRoot,
      )) {
        try {
          if (new RegExp(pattern).test(segment)) {
            return asSchemaNode(subSchema);
          }
        } catch {
          /* invalid pattern in schema - ignore */
        }
      }
    }
  }
  for (const branch of branches) {
    const additional: unknown = branch.additionalProperties;
    if (additional && typeof additional === "object") {
      return asSchemaNode(additional);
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
export function lookupSchemaPath(
  schema: SchemaRoot,
  segments: Array<string | number>,
): SchemaNode {
  let node: SchemaNode = schema;
  for (const segment of segments) {
    if (typeof segment === "number") {
      const resolved = resolveRef(node, schema);
      if (!resolved || !resolved.items) {
        return null;
      }
      node = asSchemaNode(resolved.items);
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

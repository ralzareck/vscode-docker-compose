"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pathAtOffset = pathAtOffset;
exports.resolveRef = resolveRef;
exports.branchesOf = branchesOf;
exports.lookupSchemaPath = lookupSchemaPath;
exports.buildHoverText = buildHoverText;
/**
 * Schema-hover logic for Docker Compose files.
 *
 * This module is pure (no vscode dependency) so it can be unit-tested
 * directly: it walks the YAML AST produced by the `yaml` package to find the
 * key path under the cursor, resolves that path inside the compose-spec JSON
 * schema (following $ref, allOf/oneOf/anyOf, patternProperties and list
 * items), and renders the resulting documentation as Markdown.
 */
const yaml_1 = require("yaml");
/** Longest schema description shown in a hover, in characters. */
const MAX_DESCRIPTION_LENGTH = 800;
/** Guard against infinite $ref / composition loops in (faulty) schemas. */
const MAX_SCHEMA_DEPTH = 25;
/** True when the node's [start, end] source range contains the offset. */
function inRange(node, offset) {
    return Array.isArray(node?.range) && offset >= node.range[0] && offset <= node.range[node.range.length - 1];
}
/** String value of a YAML key node (falls back to its raw source). */
function keyValue(key) {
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
function pathAtOffset(yamlDoc, offset) {
    const path = [];
    let node = yamlDoc.contents;
    if (!node || !inRange(node, offset)) {
        return null;
    }
    let guard = 0;
    while (node && guard++ < 200) {
        if (node instanceof yaml_1.YAMLMap) {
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
        }
        else if (node instanceof yaml_1.YAMLSeq) {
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
        }
        else {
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
function resolveRef(node, root, depth = 0) {
    while (node && typeof node.$ref === 'string' && node.$ref.startsWith('#/') && depth < MAX_SCHEMA_DEPTH) {
        let target = root;
        for (const raw of node.$ref.slice(2).split('/')) {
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
function branchesOf(node, root, depth = 0) {
    const out = [];
    const walk = (current, d) => {
        const resolved = resolveRef(current, root);
        if (!resolved || d > MAX_SCHEMA_DEPTH || out.includes(resolved)) {
            return;
        }
        out.push(resolved);
        for (const key of ['allOf', 'oneOf', 'anyOf']) {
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
 * Resolve a document path (from pathAtOffset) against the schema.
 *
 * - Numeric segment: descend into the array `items` schema.
 * - String segment: try `properties` on every composition branch, then
 *   `patternProperties` (regex match against the key), then fall back to a
 *   schema-valued `additionalProperties` (covers x- extension keys).
 * Returns null when the path has no schema counterpart.
 */
function lookupSchemaPath(schema, segments) {
    let node = schema;
    for (const segment of segments) {
        if (typeof segment === 'number') {
            const resolved = resolveRef(node, schema);
            if (!resolved || !resolved.items) {
                return null;
            }
            node = resolved.items;
            continue;
        }
        let next = null;
        const branches = branchesOf(node, schema);
        for (const branch of branches) {
            if (branch.properties && Object.prototype.hasOwnProperty.call(branch.properties, segment)) {
                next = branch.properties[segment];
                break;
            }
            if (branch.patternProperties) {
                for (const [pattern, subSchema] of Object.entries(branch.patternProperties)) {
                    try {
                        if (new RegExp(pattern).test(segment)) {
                            next = subSchema;
                            break;
                        }
                    }
                    catch (error) {
                        /* invalid pattern in schema - ignore */
                    }
                }
                if (next) {
                    break;
                }
            }
        }
        if (!next) {
            for (const branch of branches) {
                if (branch.additionalProperties && typeof branch.additionalProperties === 'object') {
                    next = branch.additionalProperties;
                    break;
                }
            }
        }
        if (!next) {
            return null;
        }
        node = next;
    }
    return resolveRef(node, schema);
}
/** Trim a description to `max` characters, ending truncated text with an ellipsis. */
function truncate(text, max = MAX_DESCRIPTION_LENGTH) {
    const clean = String(text).trim();
    return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}
/**
 * Render a resolved schema node as hover Markdown: the dotted document path,
 * the official description, the expected type and the allowed values (from
 * `enum`, or `const`/single-value `enum` branches of oneOf/anyOf). Returns
 * null when there is nothing meaningful to show.
 */
function buildHoverText(schemaNode, segments) {
    if (!schemaNode) {
        return null;
    }
    const lines = [];
    const displayPath = segments.filter(s => typeof s === 'string').join('.');
    if (displayPath) {
        lines.push(`**\`${displayPath}\`**`);
    }
    if (schemaNode.description) {
        lines.push(truncate(schemaNode.description));
    }
    if (schemaNode.type) {
        const type = Array.isArray(schemaNode.type) ? schemaNode.type.join(' | ') : schemaNode.type;
        lines.push(`*Type*: \`${type}\``);
    }
    if (Array.isArray(schemaNode.enum) && schemaNode.enum.length > 0) {
        lines.push(`*Allowed values*: ${schemaNode.enum.map(v => '`' + v + '`').join(', ')}`);
    }
    else if (schemaNode.oneOf || schemaNode.anyOf) {
        const options = [];
        for (const branch of schemaNode.oneOf || schemaNode.anyOf || []) {
            if (branch && branch.const !== undefined) {
                options.push(branch.const);
            }
            else if (branch && branch.enum && branch.enum.length === 1) {
                options.push(branch.enum[0]);
            }
        }
        if (options.length > 0) {
            lines.push(`*Allowed values*: ${options.map(v => '`' + v + '`').join(', ')}`);
        }
    }
    return lines.length > 0 ? lines.join('\n\n') : null;
}
//# sourceMappingURL=hover.js.map
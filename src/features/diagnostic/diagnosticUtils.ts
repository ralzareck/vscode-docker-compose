/**
 * Utility functions for Diagnostic Provider.
 */

import * as vscode from "vscode";
import * as YAML from "yaml";
import { isNode } from "yaml";
import type { Node } from "yaml";
import type { ErrorObject } from "ajv";

import { extraPropertyOf } from "@src/lib/errors/ajvErrors";
import {
  getNode,
  keyRangeAt,
  nodeRange,
  pointerKeys,
} from "@src/lib/yaml/yamlAst";

/**
 * Compose merges files with the custom YAML tags `!reset` (remove the value
 * inherited from the base file) and `!override` (replace instead of merge).
 * They are valid in any compose file but unknown to the YAML core schema,
 * which would resolve the tagged node to a plain string and fail the JSON
 * schema. For validation they mean: `!override` is just the plain value, and
 * a `!reset` entry does not exist, so it is removed (an `environment: !reset
 * null` must not be validated as `environment: null`). Operates on the
 * parsed AST in place; source ranges of the remaining nodes are untouched.
 * @param yamlDoc The parsed YAML document (mutated).
 */
export function stripComposeTags(yamlDoc: YAML.Document.Parsed): void {
  YAML.visit(yamlDoc, {
    Pair(_key, pair) {
      const value = pair.value;
      return isNode(value) && value.tag === "!reset"
        ? YAML.visit.REMOVE
        : undefined;
    },
    Node(_key, node: Node) {
      if (node.tag === "!reset") {
        return YAML.visit.REMOVE; // an item of a sequence
      }
      if (node.tag === "!override") {
        node.tag = undefined;
      }
      return undefined;
    },
  });
}

/**
 * Map an ajv error onto the YAML node it should underline.
 *
 * - `required` / `additionalProperties` / `unevaluatedProperties` errors point
 *   at the missing or offending KEY, so the key name is appended to the path
 *   and (when available) the key node's own range is used.
 * - Other errors underline the node at error.instancePath, walking up to the
 *   closest existing ancestor if the node itself is not in the document.
 * @param document The document containing the YAML.
 * @param yamlDoc The parsed YAML document.
 * @param error The AJV validation error.
 * @returns The range to underline for the error.
 */
export function rangeForError(
  document: vscode.TextDocument,
  yamlDoc: YAML.Document.Parsed,
  error: ErrorObject,
): vscode.Range {
  const keys = pointerKeys(error.instancePath || "");

  if (
    error.keyword === "required" &&
    error.params &&
    error.params.missingProperty
  ) {
    keys.push(error.params.missingProperty);
  }
  const extraProperty = extraPropertyOf(error);
  if (extraProperty !== undefined) {
    keys.push(extraProperty);
    // Prefer the precise range of the offending key node itself.
    const keyRange = keyRangeAt(document, yamlDoc, keys);
    if (keyRange) {
      return keyRange;
    }
  }

  // The node may not exist (e.g. missing required property): underline the
  // closest ancestor that does.
  let node = getNode(yamlDoc, keys);
  for (let depth = keys.length; !node && depth > 0; depth--) {
    node = getNode(yamlDoc, keys.slice(0, depth - 1));
  }
  // An empty value (`key:` with nothing after it) is a zero-width scalar:
  // underline its KEY instead, otherwise the range collapses to the
  // document start and the squiggle points at the wrong place entirely.
  if (
    node &&
    Array.isArray(node.range) &&
    node.range[0] === node.range[node.range.length - 1]
  ) {
    const keyRange = keyRangeAt(document, yamlDoc, keys);
    if (keyRange) {
      return keyRange;
    }
  }
  return nodeRange(document, node) ?? new vscode.Range(0, 0, 0, 1);
}

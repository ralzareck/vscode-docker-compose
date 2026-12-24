/**
 * VS Code folding range provider: collapsible regions for the Outline-style
 * structure of a compose file.
 *
 * Purely AST-based (no schema needed, like the symbol provider): every block
 * mapping or sequence that spans more than one line becomes a folding range,
 * starting at its KEY's line — so `db:` with its block on the following lines
 * folds as one region, the way VS Code's indentation folding behaves. Flow
 * collections written on a single line (`build: { context: . }`) produce no
 * range — there is nothing to fold. Reuses the per-document YAML AST cache
 * from @src/lib/yaml/yamlDocs, so no extra parsing happens; the cache
 * substitutes Jinja templates with same-length placeholders, so the offsets
 * are valid original coordinates in either language mode.
 */
import * as vscode from "vscode";
import { YAMLMap, YAMLSeq } from "yaml";
import type { ParsedNode } from "yaml";

import { isComposeDocument } from "@src/lib/config";
import { getYamlDoc } from "@src/lib/yaml/yamlDocs";

/** Stack guard for pathological nesting, like the symbol provider's. */
const MAX_FOLD_DEPTH = 20;

export class FoldingRangeProvider implements vscode.FoldingRangeProvider {
  /**
   * Folding ranges of a compose document. Like the hover and completion
   * providers, isComposeDocument() is re-checked on every request: the
   * document selector is fixed at activation, while the opt-in `.yml`
   * support (dockerComposeSyntax.includeYml) can change at any time.
   * @param document The document to fold.
   * @returns The folding ranges, empty when the document is not a compose
   *   file or has nothing foldable.
   */
  public provideFoldingRanges(
    document: vscode.TextDocument,
  ): vscode.FoldingRange[] {
    if (!isComposeDocument(document)) {
      return [];
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc || !yamlDoc.contents) {
      return [];
    }
    const ranges: vscode.FoldingRange[] = [];
    // The root node IS the whole file: folding it would offer one region
    // spanning every line, which only duplicates the editor's own outline.
    // Only its children (the top-level keys) become fold starts.
    this.collectChildren(document, yamlDoc.contents, 0, ranges);
    return this.deduplicate(ranges);
  }

  /**
   * Emit a folding range for a collection node (anchored at the given start
   * offset when the collection is a mapping value, so the fold begins at the
   * key line) and recurse into its children.
   * @param document The document the AST offsets refer to.
   * @param node The AST node to fold and descend into.
   * @param startOffset Where the fold starts (defaults to the node itself).
   * @param depth Current nesting depth (stack guard).
   * @param out The ranges collected so far.
   */
  private foldNode(
    document: vscode.TextDocument,
    node: ParsedNode | null | undefined,
    startOffset: number | undefined,
    depth: number,
    out: vscode.FoldingRange[],
  ): void {
    if (!node || depth > MAX_FOLD_DEPTH || !Array.isArray(node.range)) {
      return;
    }
    if (node instanceof YAMLMap || node instanceof YAMLSeq) {
      const startLine = document.positionAt(startOffset ?? node.range[0]).line;
      const endLine = this.visualEndLine(document, node.range);
      if (endLine > startLine) {
        out.push(new vscode.FoldingRange(startLine, endLine));
      }
      this.collectChildren(document, node, depth, out);
    }
  }

  /**
   * The last line a node visually occupies. The yaml package's node ranges
   * are exclusive and include the trailing line break, so positionAt(range[1])
   * lands on the first column of the NEXT line for every block collection —
   * one line past the visible end. When the end offset sits at a line start,
   * the fold therefore ends on the line before.
   * @param document The document the offsets refer to.
   * @param range The node's [start, end] offsets.
   * @returns The visual end line.
   */
  private visualEndLine(
    document: vscode.TextDocument,
    range: [number, number, number],
  ): number {
    const end = document.positionAt(range[1]);
    if (end.character === 0 && range[1] > range[0] && end.line > 0) {
      return end.line - 1;
    }
    return end.line;
  }

  /**
   * Descend into the children of a collection node: mapping values fold from
   * their key's line, sequence items from their own first line.
   * @param document The document the AST offsets refer to.
   * @param node The collection node to walk.
   * @param depth Current nesting depth (stack guard).
   * @param out The ranges collected so far.
   */
  private collectChildren(
    document: vscode.TextDocument,
    node: ParsedNode | null | undefined,
    depth: number,
    out: vscode.FoldingRange[],
  ): void {
    if (depth > MAX_FOLD_DEPTH) {
      return;
    }
    if (node instanceof YAMLMap) {
      for (const pair of node.items) {
        if (!pair.value) {
          continue;
        }
        const startOffset = Array.isArray(pair.key?.range)
          ? pair.key.range[0]
          : undefined;
        this.foldNode(document, pair.value, startOffset, depth + 1, out);
      }
    } else if (node instanceof YAMLSeq) {
      for (const item of node.items) {
        this.foldNode(document, item, undefined, depth + 1, out);
      }
    }
  }

  /**
   * Drop duplicate ranges (possible through YAML merge keys: two keys aliasing
   * the same anchored mapping would produce two identical folds).
   * @param ranges The collected ranges, in document order.
   * @returns The same ranges without duplicates.
   */
  private deduplicate(ranges: vscode.FoldingRange[]): vscode.FoldingRange[] {
    const seen = new Set<string>();
    return ranges.filter((range) => {
      const key = `${range.start}:${range.end}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }
}

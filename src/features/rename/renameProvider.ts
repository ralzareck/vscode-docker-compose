/**
 * VS Code rename provider for compose cross-references: renaming a service,
 * network, volume, config or secret at its top-level definition key updates
 * every reference to it in the document (depends_on entries, networks map
 * keys, volume mount sources, config/secret grants) — and renaming a
 * reference updates the definition plus its sibling references.
 *
 * The edits are scoped to the current document, like the cross-reference
 * navigation and diagnostics: in files that pull definitions in via
 * `include:`, only the local occurrences are renamed. The AST work lives in
 * @src/lib/compose/composeRefs; the parsed documents come from the shared
 * per-document YAML AST cache.
 */
import * as vscode from "vscode";

import {
  collectComposeRefs,
  definitionAtOffset,
  definitionOfName,
  isValidRefName,
  refAtOffset,
  refNameOffsets,
  type ComposeRef,
} from "@src/lib/compose/composeRefs";
import { isComposeDocument } from "@src/lib/config";
import { getYamlDoc, getTemplateSpans } from "@src/lib/yaml/yamlDocs";
import { rangeFromOffsets } from "@src/lib/yaml/yamlAst";

/** A renameable name under a cursor: a definition or a reference. */
interface RenameTarget {
  ref: ComposeRef;
  /** Half-open [start, end) offsets of the name token. */
  offsets: [number, number];
}

export class RenameProvider implements vscode.RenameProvider {
  /**
   * The name token under the cursor, when it is a renameable definition or
   * reference. Not renameable: the implicit `default` network (renaming it
   * would change compose semantics) and names inside Jinja template spans
   * (they are generated at render time, not literal).
   */
  public prepareRename(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): { range: vscode.Range; placeholder: string } | null {
    const target = this.resolveTarget(document, position);
    if (!target) {
      return null;
    }
    return {
      range: rangeFromOffsets(document, target.offsets[0], target.offsets[1]),
      placeholder: target.ref.name,
    };
  }

  /**
   * Rename the definition (when it exists in this document) and every
   * reference to the name. Returns null (nothing happens) when the cursor is
   * not on a renameable name or the new name is not a valid compose name.
   */
  public provideRenameEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
  ): vscode.WorkspaceEdit | null {
    const target = this.resolveTarget(document, position);
    if (!target || !isValidRefName(newName)) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }
    const text = document.getText();
    const { kind, name } = target.ref;

    // The definition key, when present in this document: the cursor may sit
    // on a reference whose target lives in another file (include:) — then
    // only the references in this document are renamed.
    const targets: Array<[number, number]> = [];
    const definition = definitionOfName(yamlDoc, kind, name);
    if (definition) {
      const offsets = refNameOffsets(text, definition);
      if (offsets) {
        targets.push(offsets);
      }
    }
    // Every reference to the name, in any of the supported syntaxes.
    for (const ref of collectComposeRefs(yamlDoc)) {
      if (ref.kind !== kind || ref.name !== name) {
        continue;
      }
      const offsets = refNameOffsets(text, ref);
      if (offsets) {
        targets.push(offsets);
      }
    }

    const workspaceEdit = new vscode.WorkspaceEdit();
    for (const [start, end] of targets.sort((a, b) => a[0] - b[0])) {
      workspaceEdit.replace(
        document.uri,
        rangeFromOffsets(document, start, end),
        newName,
      );
    }
    return workspaceEdit;
  }

  /**
   * The renameable name under the cursor: a top-level definition key or a
   * cross-reference, outside template spans, never the implicit `default`
   * network.
   */
  private resolveTarget(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): RenameTarget | null {
    if (!isComposeDocument(document)) {
      return null;
    }
    const yamlDoc = getYamlDoc(document);
    if (!yamlDoc) {
      return null;
    }
    const offset = document.offsetAt(position);
    const ref =
      refAtOffset(yamlDoc, offset) ?? definitionAtOffset(yamlDoc, offset);
    if (!ref) {
      return null;
    }
    if (ref.kind === "network" && ref.name === "default") {
      return null;
    }
    const offsets = refNameOffsets(document.getText(), ref);
    if (!offsets) {
      return null;
    }
    // Templated names are generated at render time; renaming the literal
    // would not affect what compose actually sees.
    const spans = getTemplateSpans(document);
    if (
      spans.some((span) => offsets[0] < span.end && offsets[1] > span.start)
    ) {
      return null;
    }
    return { ref, offsets };
  }
}

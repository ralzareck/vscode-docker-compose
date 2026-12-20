/**
 * Documentation for the Compose-specific YAML merge tags, shown as a hover
 * when the cursor is on a `!override` or `!reset` tag (or the value it
 * applies to). Pure logic, no vscode dependency.
 *
 * The tags control how Compose combines values when YAML anchors are merged
 * (`&anchor` / `*alias`, or `extends` / `include`): by default Compose
 * deep-merges maps and concatenates sequences, which is not always what a
 * service definition wants — these two tags opt out of the merge.
 */

/** Markdown body per merge tag. */
const MERGE_TAG_DOCS: Record<string, string> = {
  "!override":
    "When this service (or file) is merged with another — via YAML anchors (`&name` / `*name`), `extends` or `include` — the tagged value **replaces** the base value entirely instead of Compose's default merge behaviour: maps and sequences coming from the base definition are discarded, not combined.",
  "!reset":
    "When this service (or file) is merged with another — via YAML anchors (`&name` / `*name`), `extends` or `include` — the tagged value **clears** whatever the base definition had, instead of merging with it. Use `!reset null` to remove an inherited key's value.",
};

/**
 * The merge tag a node carries, when it is one of the documented ones.
 * @param tag The raw tag of a YAML node (e.g. "!!str", "!override").
 * @returns The Compose merge tag, or null.
 */
export function composeMergeTag(tag: string | null | undefined): string | null {
  return tag === "!override" || tag === "!reset" ? tag : null;
}

/**
 * Render the hover Markdown for a Compose merge tag.
 * @param tag The merge tag ("!override" or "!reset").
 * @returns The Markdown explaining the tag's merge semantics.
 */
export function mergeTagMarkdown(tag: string): string {
  const body = MERGE_TAG_DOCS[tag];
  return body ? `**\`${tag}\`**\n\n${body}` : `**\`${tag}\`**`;
}

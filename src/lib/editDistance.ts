/**
 * Edit distance for "did you mean" suggestions: when the schema rejects an
 * unknown property, the closest known property name by Levenshtein distance
 * is offered as a rename quick fix. Pure string logic, no vscode dependency.
 */

/**
 * Levenshtein edit distance between two strings (insertions, deletions and
 * substitutions each cost 1). Case-sensitive on purpose: a case-only typo
 * ("Environment" for "environment") scores a distance of 1 and correctly
 * ranks as the top suggestion. Uses the classic single-row
 * dynamic-programming variant: O(len(a) * len(b)) time, O(len(a)) space.
 * @param a The first string.
 * @param b The second string.
 * @returns The minimal number of single-character edits between a and b.
 */
export function levenshtein(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a.length === 0) {
    return b.length;
  }
  if (b.length === 0) {
    return a.length;
  }
  // previous[j] = distance between a[0..i-1] and b[0..j-1] for the row above.
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitutionCost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        // Deletion (drop a[i-1]), insertion (add b[j-1]), substitution.
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + substitutionCost,
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/**
 * The candidate closest to the given name, or null when nothing is close
 * enough to plausibly be a typo of it. The threshold grows with the name's
 * length (a 3-character key is one edit from half its neighbours, a 12-character
 * key can afford three), so short names do not suggest absurd renames.
 * @param name The unknown name.
 * @param candidates The known names to choose from.
 * @returns The best candidate within the threshold, or null.
 */
export function closestMatch(
  name: string,
  candidates: Iterable<string>,
): string | null {
  // One edit per ~3 characters, but always allow at least one.
  const maxDistance = Math.max(1, Math.floor(name.length / 3));
  let best: string | null = null;
  let bestDistance = maxDistance + 1;
  for (const candidate of candidates) {
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return bestDistance <= maxDistance ? best : null;
}

/**
 * Constants for Diagnostic Provider.
 */

/**
 * Characters that mark a real regex pattern. Used to filter
 * `patternProperties`: only literal patterns (like `^x-`) become
 * suggestions, complex ones (like `^[a-zA-Z0-9._-]+$`) are skipped.
 */
export const REGEX_SPECIAL = /[\](){}+*|?\\]/;

/**
 * A key line: optional indent, optional "- " sequence marker, then the
 * (possibly quoted) key followed by ':'. The key is captured in one of the
 * three groups (double-quoted, single-quoted, bare).
 */
export const KEY_LINE_PATTERN =
  /^[\t ]*(?:-\s+)?(?:"([^"]+)"|'([^']+)'|([^\s:#]+)):/;

/**
 * Word characters of a partial key the user may be typing; used to strip the
 * unfinished key off the path returned by pathAtOffset.
 */
export const PARTIAL_KEY_PATTERN = /[A-Za-z0-9_.-]+$/;

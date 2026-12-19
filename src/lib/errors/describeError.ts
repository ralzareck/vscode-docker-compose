/**
 * Functions used to handle errors and print messages to logger.
 */

/**
 * Human-readable message for an unknown caught error, for use in logs and
 * user-facing messages.
 * @param error The unknown caught error. 
 * @returns The error message, or the stringified value.
 */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

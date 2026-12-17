/**
 * Pure helpers to filter and describe ajv validation errors before they are
 * turned into diagnostics. No vscode dependency: these only see ajv error
 * objects.
 */

import type { ErrorObject } from "ajv";

/**
 * The offending key of an additionalProperties / unevaluatedProperties
 * error, or undefined for any other error.
 * @param error The AJV validation error.
 * @returns The extra property name, or undefined.
 */
export function extraPropertyOf(error: ErrorObject): string | undefined {
  if (
    error.keyword !== "additionalProperties" &&
    error.keyword !== "unevaluatedProperties"
  ) {
    return undefined;
  }
  return error.params?.additionalProperty ?? error.params?.unevaluatedProperty;
}

/**
 * Drop the false "must NOT have unevaluated properties" errors ajv produces
 * for the siblings of a genuinely broken property. The compose-spec service
 * schema is `allOf: [container_spec, workload_spec]` + `unevaluatedProperties:
 * false`, and ajv discards the property evaluations of an allOf branch that
 * failed: one error inside the service (e.g. `logging:` with an empty value,
 * which must be an object) makes every OTHER property of that same branch
 * surface as bogus unevaluated-properties errors. They are suppressed when a
 * more specific error exists inside the same object; once it is fixed, any
 * real extra property is reported on the next validation pass.
 * @param errors The raw ajv errors.
 * @returns The errors worth reporting.
 */
export function filterAjvErrors(errors: ErrorObject[]): ErrorObject[] {
  return dropUnevaluatedCascade(dropOneOfNoise(errors));
}

/**
 * Reduce the noise ajv produces for `oneOf` / `anyOf` (compose-spec uses them
 * for every "list or map" key such as depends_on, environment or ports):
 * - the generic "must match exactly one schema in oneOf" parent error says
 *   nothing the branch errors do not, so it is dropped whenever at least one
 *   branch reported its own error at or below the same location;
 * - when the value had the right shape for one branch, the "must be array" /
 *   "must be object" type errors of the OTHER branches are wrong-shape noise:
 *   they are dropped when a deeper error exists below the same location.
 * A value of the wrong type everywhere (`ports: 12`) keeps its type errors.
 * @param errors The raw ajv errors.
 * @returns The errors without composition noise.
 */
function dropOneOfNoise(errors: ErrorObject[]): ErrorObject[] {
  const isParent = (error: ErrorObject): boolean =>
    error.keyword === "oneOf" || error.keyword === "anyOf";
  const parentPaths = new Set(
    errors.filter(isParent).map((error) => String(error.instancePath || "")),
  );
  return errors.filter((error) => {
    const path = String(error.instancePath || "");
    const below = `${path}/`;
    if (isParent(error)) {
      return !errors.some((other) => {
        const otherPath = String(other.instancePath || "");
        return (
          !isParent(other) &&
          (otherPath === path || otherPath.startsWith(below))
        );
      });
    }
    if (error.keyword === "type" && parentPaths.has(path)) {
      return !errors.some(
        (other) =>
          !isParent(other) &&
          String(other.instancePath || "").startsWith(below),
      );
    }
    return true;
  });
}

/**
 * Drop the cascade of false unevaluatedProperties errors (see filterAjvErrors).
 * @param errors The errors, after composition noise was removed.
 * @returns The errors worth reporting.
 */
function dropUnevaluatedCascade(errors: ErrorObject[]): ErrorObject[] {
  return errors.filter((error, index) => {
    if (error.keyword !== "unevaluatedProperties") {
      return true;
    }
    const path = `${error.instancePath || ""}/`;
    return !errors.some(
      (other, otherIndex) =>
        otherIndex !== index &&
        String(other.instancePath || "").startsWith(path),
    );
  });
}

/**
 * Build a diagnostic message from an ajv error, appending the useful
 * parameters ajv leaves out of its short messages: the offending property
 * name for additionalProperties/unevaluatedProperties, the allowed values
 * for enum errors.
 * @param error The AJV validation error.
 * @returns A human-readable message.
 */
export function describeAjvError(error: ErrorObject): string {
  const base = error.message || error.keyword || "schema validation failed";
  const extraProperty = extraPropertyOf(error);
  if (extraProperty !== undefined) {
    return `${base}: '${extraProperty}'`;
  }
  const allowedValues = error.params?.allowedValues;
  if (error.keyword === "enum" && Array.isArray(allowedValues)) {
    return `${base} (${allowedValues.map((value: unknown) => JSON.stringify(value)).join(", ")})`;
  }
  return base;
}

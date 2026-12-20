/**
 * Unit tests for src/lib/errors/ajvErrors.ts: the offending-property
 * extraction, the human-readable ajv error messages and the composition-noise
 * filtering (oneOf/anyOf parent noise, wrong-shape branch errors, the
 * unevaluatedProperties cascade). Pure logic, no vscode dependency.
 * Run with `npm test`.
 */
import { describe, it, expect } from "vitest";
import type { ErrorObject } from "ajv";

import {
  extraPropertyOf,
  describeAjvError,
  filterAjvErrors,
} from "@src/lib/errors/ajvErrors";

/** Build an ajv-like error object; only the members the code reads. */
function ajvError(
  keyword: string,
  instancePath: string,
  params: Record<string, unknown> = {},
  message?: string,
): ErrorObject {
  return {
    keyword,
    instancePath,
    params,
    message: message ?? `must be ${keyword}`,
  } as unknown as ErrorObject;
}

describe("extraPropertyOf", () => {
  it("extracts additionalProperty from additionalProperties errors", () => {
    const error = ajvError("additionalProperties", "/services", {
      additionalProperty: "x-custom",
    });
    expect(extraPropertyOf(error)).toBe("x-custom");
  });

  it("extracts unevaluatedProperty from unevaluatedProperties errors", () => {
    const error = ajvError("unevaluatedProperties", "/services/web", {
      unevaluatedProperty: "bogus",
    });
    expect(extraPropertyOf(error)).toBe("bogus");
  });

  it("returns undefined for other keywords", () => {
    expect(
      extraPropertyOf(
        ajvError("type", "/services", { additionalProperty: "x" }),
      ),
    ).toBeUndefined();
  });

  it("returns undefined when the params carry no property", () => {
    expect(
      extraPropertyOf(ajvError("additionalProperties", "/")),
    ).toBeUndefined();
  });
});

describe("describeAjvError", () => {
  it("returns the base message for plain errors", () => {
    const error = ajvError("type", "/services/web", {}, "must be object");
    expect(describeAjvError(error)).toBe("must be object");
  });

  it("appends the offending property for additionalProperties errors", () => {
    const error = ajvError(
      "additionalProperties",
      "/services",
      { additionalProperty: "x-custom" },
      "must NOT have additional properties",
    );
    expect(describeAjvError(error)).toBe(
      "must NOT have additional properties: 'x-custom'",
    );
  });

  it("appends the allowed values for enum errors", () => {
    const error = ajvError(
      "enum",
      "/services/web/restart",
      { allowedValues: ["no", "always", "on-failure"] },
      "must be equal to one of the allowed values",
    );
    expect(describeAjvError(error)).toBe(
      'must be equal to one of the allowed values ("no", "always", "on-failure")',
    );
  });

  it("falls back to the keyword when there is no message", () => {
    const error = ajvError("required", "/services/web", {});
    (error as { message?: string }).message = undefined;
    expect(describeAjvError(error)).toBe("required");
  });

  it("falls back to a generic text when neither message nor keyword help", () => {
    const error = ajvError("", "/", {});
    (error as { message?: string }).message = undefined;
    (error as { keyword?: string }).keyword = "";
    expect(describeAjvError(error)).toBe("schema validation failed");
  });
});

describe("filterAjvErrors", () => {
  it("keeps errors unrelated to composition", () => {
    const errors = [
      ajvError("type", "/services/web/image", {}, "must be string"),
    ];
    expect(filterAjvErrors(errors)).toEqual(errors);
  });

  it("drops a oneOf parent error when a branch reported below it", () => {
    const parent = ajvError("oneOf", "/services/web/ports/0");
    const branch = ajvError(
      "type",
      "/services/web/ports/0",
      {},
      "must be string",
    );
    const kept = filterAjvErrors([parent, branch]);
    expect(kept).toEqual([branch]);
  });

  it("keeps a oneOf parent error when no branch reported anything", () => {
    const parent = ajvError("oneOf", "/services/web/ports/0");
    expect(filterAjvErrors([parent])).toEqual([parent]);
  });

  it("keeps wrong-shape type errors when the value matches no branch (ports: 12)", () => {
    const arrayType = ajvError(
      "type",
      "/services/web/ports",
      {},
      "must be array",
    );
    const objectType = ajvError(
      "type",
      "/services/web/ports",
      {},
      "must be object",
    );
    const parent = ajvError("oneOf", "/services/web/ports");
    // No error below /services/web/ports: the type errors are the real signal.
    expect(filterAjvErrors([arrayType, objectType, parent])).toEqual([
      arrayType,
      objectType,
    ]);
  });

  it("drops sibling branch type errors when one branch has a deeper error", () => {
    // depends_on: [ ok: {...}, bad ] — array branch has a deeper error, the
    // map branch's "must be object" is noise at the same location.
    const parent = ajvError("oneOf", "/services/web/depends_on");
    const deepError = ajvError(
      "type",
      "/services/web/depends_on/0",
      {},
      "must be string",
    );
    const otherBranchType = ajvError(
      "type",
      "/services/web/depends_on",
      {},
      "must be object",
    );
    const kept = filterAjvErrors([parent, deepError, otherBranchType]);
    expect(kept).toEqual([deepError]);
  });

  it("keeps a genuine unevaluatedProperties error when nothing else is wrong", () => {
    const extra = ajvError("unevaluatedProperties", "/services/web", {
      unevaluatedProperty: "bogus",
    });
    expect(filterAjvErrors([extra])).toEqual([extra]);
  });

  it("drops the unevaluatedProperties cascade when a real error exists below", () => {
    // One broken property inside the service makes ajv report every OTHER
    // property of the same allOf branch as unevaluated; only the real error
    // is worth showing.
    const real = ajvError(
      "type",
      "/services/web/logging",
      {},
      "must be object",
    );
    const cascade1 = ajvError("unevaluatedProperties", "/services/web", {
      unevaluatedProperty: "image",
    });
    const cascade2 = ajvError("unevaluatedProperties", "/services/web", {
      unevaluatedProperty: "restart",
    });
    expect(filterAjvErrors([real, cascade1, cascade2])).toEqual([real]);
  });

  it("returns an empty array for an empty input", () => {
    expect(filterAjvErrors([])).toEqual([]);
  });
});

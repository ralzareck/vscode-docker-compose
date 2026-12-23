/**
 * Tests for the edit-distance helpers backing the "did you mean" quick fix:
 * levenshtein() (classic DP distances) and closestMatch() (thresholded best
 * candidate). Pure string logic, no vscode dependency.
 */
import { describe, expect, test } from "vitest";

import { closestMatch, levenshtein } from "@src/lib/editDistance";

describe("levenshtein", () => {
  test("identical strings -> 0", () => {
    expect(levenshtein("environment", "environment")).toBe(0);
  });

  test("empty strings -> the other string's length", () => {
    expect(levenshtein("", "environment")).toBe(11);
    expect(levenshtein("image", "")).toBe(5);
    expect(levenshtein("", "")).toBe(0);
  });

  test("case-only difference scores 1 (a substitution)", () => {
    expect(levenshtein("Environment", "environment")).toBe(1);
  });

  test("a single insertion, deletion or substitution each score 1", () => {
    expect(levenshtein("enviroment", "environment")).toBe(1); // insertion
    expect(levenshtein("envirnment", "environment")).toBe(1); // deletion
    expect(levenshtein("environmont", "environment")).toBe(1); // substitution
  });

  test("completely different strings score their length distance", () => {
    expect(levenshtein("image", "ports")).toBe(5);
  });
});

describe("closestMatch", () => {
  const serviceKeys = [
    "image",
    "environment",
    "depends_on",
    "healthcheck",
    "networks",
    "volumes",
  ];

  test("a one-edit typo of a known name is suggested", () => {
    expect(closestMatch("enviroment", serviceKeys)).toBe("environment");
    expect(closestMatch("netwoks", serviceKeys)).toBe("networks");
  });

  test("a case-only typo is suggested (a single substituted character)", () => {
    expect(closestMatch("Depends_On", serviceKeys)).toBe("depends_on");
    expect(closestMatch("Image", serviceKeys)).toBe("image");
  });

  test("names further than the threshold produce no suggestion", () => {
    // 10 characters: the threshold is 3, and nothing is within 3 edits.
    expect(closestMatch("zzzzzzzzzz", serviceKeys)).toBeNull();
  });

  test("short names only allow one edit", () => {
    // 4 characters: the threshold is 1, so "imag" is one edit from "image",
    // while the 3-character "ima" is two edits away and gets no suggestion.
    expect(closestMatch("imag", serviceKeys)).toBe("image");
    expect(closestMatch("ima", serviceKeys)).toBeNull();
  });

  test("the closest candidate wins over other candidates", () => {
    expect(closestMatch("environments", [...serviceKeys, "env_file"])).toBe(
      "environment",
    );
  });

  test("no candidates -> no suggestion", () => {
    expect(closestMatch("environment", [])).toBeNull();
  });

  test("the exact name is a distance-0 match (the caller filters those first)", () => {
    expect(closestMatch("image", serviceKeys)).toBe("image");
  });
});

/**
 * Unit tests for the compose `${VAR}` interpolation scanner and its
 * length-preserving substitution (@src/lib/template/interpolation).
 */

import * as YAML from "yaml";
import { describe, expect, test } from "vitest";

import { findVarSpans, substituteVars } from "@src/lib/template/interpolation";

/** Shorthand: the span texts found in the input. */
function spanTexts(text: string): string[] {
  return findVarSpans(text).map((s) => text.slice(s.start, s.end));
}

describe("findVarSpans", () => {
  test("finds a braced interpolation", () => {
    expect(spanTexts("replicas: ${COUNT}")).toEqual(["${COUNT}"]);
  });

  test("finds the modifier forms unchanged", () => {
    expect(spanTexts("a: ${V:-default}")).toEqual(["${V:-default}"]);
    expect(spanTexts("a: ${V-default}")).toEqual(["${V-default}"]);
    expect(spanTexts("a: ${V:?error}")).toEqual(["${V:?error}"]);
    expect(spanTexts("a: ${V?error}")).toEqual(["${V?error}"]);
  });

  test("finds several spans in one line", () => {
    expect(spanTexts("image: ${REGISTRY}/app:${TAG}")).toEqual([
      "${REGISTRY}",
      "${TAG}",
    ]);
  });

  test("does not treat the $$ escape as an interpolation", () => {
    expect(spanTexts("cmd: $$COUNT")).toEqual([]);
    expect(spanTexts("cmd: $${COUNT}")).toEqual([]);
  });

  test("ignores a bare $VAR and a lone dollar", () => {
    expect(spanTexts("cmd: $COUNT costs $5")).toEqual([]);
  });

  test("empty ${} is not a span (compose rejects it, error must show)", () => {
    expect(spanTexts("a: ${}")).toEqual([]);
  });

  test("unterminated ${ spans to the end of its line", () => {
    const text = "replicas: ${COUNT\nimage: nginx\n";
    const spans = findVarSpans(text);
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("${COUNT");
  });

  test("a } on a later line does not close a ${ (line-local scan)", () => {
    const text = "a: ${VAR\nb: } whatever\n";
    const spans = findVarSpans(text);
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("${VAR");
  });

  test("scanning continues after each span", () => {
    expect(spanTexts("${A} plain ${B} ${C:-x}")).toEqual([
      "${A}",
      "${B}",
      "${C:-x}",
    ]);
  });

  test("returns no spans for text without interpolations", () => {
    expect(findVarSpans("services:\n  web:\n    image: nginx\n")).toEqual([]);
  });
});

describe("substituteVars", () => {
  test("is length-preserving", () => {
    const text = "services:\n  web:\n    replicas: ${COUNT}\n";
    expect(substituteVars(text).text).toHaveLength(text.length);
  });

  test("replaces each span with the numeric placeholder 0...01", () => {
    const text = "replicas: ${COUNT}";
    const { text: out, spans } = substituteVars(text);
    expect(out.slice(spans[0].start, spans[0].end)).toBe("00000001");
  });

  test("the placeholder parses as the integer 1 where a scalar is expected", () => {
    const { text } = substituteVars(
      "services:\n  web:\n    replicas: ${COUNT}\n",
    );
    const doc = YAML.parse(text) as { services: { web: { replicas: number } } };
    expect(doc.services.web.replicas).toBe(1);
  });

  test("the placeholder is equally valid inside strings", () => {
    const { text } = substituteVars('image: "${REGISTRY}/app"\n');
    // "${REGISTRY}" is 11 characters -> eleven placeholder digits.
    expect(text).toBe('image: "00000000001/app"\n');
  });

  test("leaves $$ escapes untouched", () => {
    const { text, spans } = substituteVars("cmd: $$COUNT $${X}\n");
    expect(text).toBe("cmd: $$COUNT $${X}\n");
    expect(spans).toEqual([]);
  });

  test("substitutes all spans in one pass", () => {
    const { text: out, spans } = substituteVars(
      "image: ${REGISTRY}/app:${TAG}\n",
    );
    expect(spans).toHaveLength(2);
    expect(out).toBe("image: 00000000001/app:000001\n");
  });

  test("handles an unterminated span at end of input", () => {
    const { text: out, spans } = substituteVars("replicas: ${COUNT");
    expect(spans).toHaveLength(1);
    // "${COUNT" (no closing brace) is 7 characters.
    expect(out.slice(spans[0].start, spans[0].end)).toBe("0000001");
  });
});

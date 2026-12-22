/**
 * Tests for Jinja template handling (lib/template/jinja.ts): span scanning
 * ({{ ... }} / {% ... %} / {# ... #}, unterminated tokens), length-preserving
 * substitution (numeric placeholders, blanked statement lines) and the
 * overlap filter used by diagnostics.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode; the
 * module itself is pure string logic and needs no stubs.
 */
import { describe, expect, test } from "vitest";
import * as YAML from "yaml";

import {
  findTemplateSpans,
  overlapsTemplateSpan,
  substituteJinja,
} from "@src/lib/template/jinja";
import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";

describe("findTemplateSpans", () => {
  test("plain YAML has no spans", () => {
    expect(findTemplateSpans("services:\n  web:\n    image: nginx\n")).toEqual(
      [],
    );
  });

  test("finds expression, statement and comment spans with kinds", () => {
    const spans = findTemplateSpans("a: {{ x }}\n{% if y %}\nb: {# note #}\n");
    expect(spans.map((s) => s.kind)).toEqual([
      "expression",
      "statement",
      "comment",
    ]);
    const text = "a: {{ x }}\n{% if y %}\nb: {# note #}\n";
    expect(text.slice(spans[0].start, spans[0].end)).toBe("{{ x }}");
    expect(text.slice(spans[1].start, spans[1].end)).toBe("{% if y %}");
    expect(text.slice(spans[2].start, spans[2].end)).toBe("{# note #}");
  });

  test("spans are found inside quotes (the template engine renders them)", () => {
    const spans = findTemplateSpans('image: "{{ registry }}/app:{{ tag }}"');
    expect(spans).toHaveLength(2);
  });

  test("unterminated token extends to the end of its line only", () => {
    const text = "a: {{ oops\nb: plain\n";
    const spans = findTemplateSpans(text);
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("{{ oops");
  });

  test("scans are sequential and non-overlapping", () => {
    const text = "{{ a }} {% b %} {{ c }}";
    const spans = findTemplateSpans(text);
    expect(spans).toHaveLength(3);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].start).toBeGreaterThanOrEqual(spans[i - 1].end);
    }
  });

  test("a brace-only flow mapping is not a template", () => {
    expect(findTemplateSpans("a: {b: c}")).toEqual([]);
  });
});

describe("substituteJinja", () => {
  test("preserves the total text length (core invariant)", () => {
    const text = "a: {{ x }}\n{% if y %}\n  image: {{ img }}\n{% endif %}\n";
    const { text: out, spans } = substituteJinja(text);
    expect(out).toHaveLength(text.length);
    expect(spans).toHaveLength(4);
  });

  test("expressions become numeric placeholders that parse as integers", () => {
    const { text } = substituteJinja("replicas: {{ count }}\n");
    expect(text).toBe("replicas: 00000000001\n");
    const parsed = YAML.parse(text) as { replicas: number };
    expect(parsed.replicas).toBe(1);
  });

  test("string fields keep a valid string value", () => {
    const { text } = substituteJinja('image: "{{ registry }}/app"\n');
    expect(text).toBe('image: "00000000000001/app"\n');
    const parsed = YAML.parse(text) as { image: string };
    expect(parsed.image).toBe("00000000000001/app");
  });

  test("statement lines standing alone are blanked out", () => {
    const source =
      "services:\n{% if x %}\n  web:\n    image: nginx\n{% endif %}\n";
    const { text } = substituteJinja(source);
    const parsed = YAML.parse(text) as { services: { web: unknown } };
    expect(Object.keys(parsed.services)).toEqual(["web"]);
    // The blanked lines keep their original offsets.
    const ifLine = source.split("\n").indexOf("{% if x %}");
    expect(text.split("\n")[ifLine]).toBe(" ".repeat("{% if x %}".length));
  });

  test("inline statements inside a value become placeholders", () => {
    const source = "command: {% if a %}run{% endif %}\n";
    const { text } = substituteJinja(source);
    // The literals between the two statements are kept; only the tokens are
    // replaced, so the value parses as a string built from placeholders.
    expect(text).toBe("command: 0000000001run00000000001\n");
    const parsed = YAML.parse(text) as { command: string };
    expect(typeof parsed.command).toBe("string");
  });

  test("spans are reported in original coordinates", () => {
    const source = "a: {{ x }}\n";
    const { text, spans } = substituteJinja(source);
    expect(text.slice(spans[0].start, spans[0].end)).toBe("0000001");
    expect(source.slice(spans[0].start, spans[0].end)).toBe("{{ x }}");
  });

  test("a substituted document parses to the same structure as the render", () => {
    const source = [
      "x-base: &base",
      "  restart: {{ restart }}",
      "services:",
      "{% for s in list %}",
      "  {{ s }}:",
      "    image: {{ image }}",
      "{% endfor %}",
      "",
    ].join("\n");
    const { text } = substituteJinja(source);
    const doc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
    expect(doc.errors).toEqual([]);
    const parsed = doc.toJS() as {
      services: Record<string, { image: string }>;
    };
    // `{{ s }}` becomes a numeric-looking key: still one service entry, and
    // the image placeholder resolves to the integer 1 (core schema).
    const entries = Object.values(parsed.services);
    expect(entries).toHaveLength(1);
    expect(entries[0].image).toBe(1);
  });
});

describe("overlapsTemplateSpan", () => {
  const { spans } = substituteJinja("a: {{ x }}\nb: plain\n");

  test("a range inside a span overlaps", () => {
    expect(overlapsTemplateSpan(spans, 3, 8)).toBe(true);
  });

  test("the exact span range overlaps", () => {
    expect(overlapsTemplateSpan(spans, spans[0].start, spans[0].end)).toBe(
      true,
    );
  });

  test("ranges outside spans do not overlap", () => {
    expect(overlapsTemplateSpan(spans, 0, 3)).toBe(false);
    expect(overlapsTemplateSpan(spans, spans[0].end, spans[0].end + 5)).toBe(
      false,
    );
    expect(overlapsTemplateSpan(spans, 12, 20)).toBe(false);
  });

  test("empty span list never overlaps", () => {
    expect(overlapsTemplateSpan([], 0, 100)).toBe(false);
  });
});

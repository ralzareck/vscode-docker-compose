/**
 * Tests for the folding range provider: block mappings and sequences that
 * span more than one line become folding ranges anchored at their key line;
 * single-line values, scalars and non-compose documents produce nothing.
 * Uses the YamlDocCache (and its Jinja substitution) through getYamlDoc, so
 * templated files fold from original coordinates too.
 *
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode.
 */
import { describe, expect, test, vi } from "vitest";

import { FoldingRangeProvider } from "@src/features/folding/foldingRangeProvider";
import { JINJA_LANGUAGE_ID } from "@src/lib/constants";
import { fakeDoc, fileUri } from "@test/stub";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const provider = new FoldingRangeProvider();

let docCounter = 0;

/**
 * The [startLine, endLine] pairs the provider offers for the document.
 * Every call gets its own URI: the YamlDocCache is keyed by URI and version,
 * and fakeDoc defaults both to shared values, so reusing one URI would serve
 * the first test's cached AST to every later test.
 */
const folds = (text: string, overrides: Record<string, unknown> = {}) => {
  const name = `/proj/fold-${++docCounter}.yaml`;
  return provider
    .provideFoldingRanges(
      fakeDoc(text, { fileName: name, uri: fileUri(name), ...overrides }),
    )
    .map((range) => [range.start, range.end]);
};

describe("folding ranges", () => {
  test("nested services fold from their key lines", () => {
    // 0 services:
    // 1   web:
    // 2     image: nginx
    // 3     environment:
    // 4       FOO: bar
    // 5   db:
    // 6     image: postgres
    const text =
      "services:\n" +
      "  web:\n" +
      "    image: nginx\n" +
      "    environment:\n" +
      "      FOO: bar\n" +
      "  db:\n" +
      "    image: postgres\n";
    expect(folds(text)).toEqual([
      [0, 6], // services (whole block, from its key)
      [1, 4], // web
      [3, 4], // environment
      [5, 6], // db — the value map alone would start on line 6
    ]);
  });

  test("sequences fold as one region; their scalar items do not", () => {
    // 0 services:
    // 1   web:
    // 2     ports:
    // 3       - "8080:80"
    // 4       - "9090:90"
    const text =
      'services:\n  web:\n    ports:\n      - "8080:80"\n      - "9090:90"\n';
    expect(folds(text)).toEqual([
      [0, 4], // services
      [1, 4], // web
      [2, 4], // ports list
    ]);
  });

  test("single-line and scalar values produce no ranges", () => {
    const text =
      "services:\n" +
      "  web:\n" +
      "    image: nginx\n" +
      "    build: { context: . }\n" +
      "    command: sleep infinity\n";
    expect(folds(text)).toEqual([
      [0, 4], // services
      [1, 4], // web
    ]);
  });

  test("merge-key aliases folding the same block are not duplicated", () => {
    // 0 defaults: &defaults
    // 1   image: nginx
    // 2 services:
    // 3   web: *defaults
    const text =
      "defaults: &defaults\n  image: nginx\nservices:\n  web: *defaults\n";
    const result = folds(text);
    expect(result).toEqual([
      [0, 1], // defaults (the anchor definition)
      [2, 3], // services
    ]);
  });

  test("top-level sequence values fold from their key", () => {
    // 0 include:
    // 1   - compose.db.yaml
    // 2   - compose.cache.yaml
    const text = "include:\n  - compose.db.yaml\n  - compose.cache.yaml\n";
    expect(folds(text)).toEqual([[0, 2]]);
  });

  test("jinja-docker-compose documents fold from original coordinates", () => {
    // 0 services:
    // 1   web:
    // 2     image: {{ registry }}/app
    // 3     deploy:
    // 4       replicas: {{ count }}
    const text =
      "services:\n" +
      "  web:\n" +
      "    image: {{ registry }}/app\n" +
      "    deploy:\n" +
      "      replicas: {{ count }}\n";
    expect(
      folds(text, {
        languageId: JINJA_LANGUAGE_ID,
        uri: fileUri("/proj/c.yaml.j2"),
        fileName: "/proj/c.yaml.j2",
      }),
    ).toEqual([
      [0, 4], // services
      [1, 4], // web
      [3, 4], // deploy
    ]);
  });

  test("non-compose documents produce nothing", () => {
    expect(
      folds("def f():\n    pass\n", {
        languageId: "python",
        fileName: "/proj/main.py",
      }),
    ).toEqual([]);
  });

  test("empty and comment-only documents produce nothing", () => {
    expect(folds("")).toEqual([]);
    expect(folds("# just a comment\n")).toEqual([]);
  });
});

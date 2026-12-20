/**
 * Tests for the injection grammar (syntaxes/docker-compose.tmLanguage.json).
 *
 * Tokenizes a representative compose file with the real TextMate engine
 * (vscode-textmate + the Oniguruma WASM regex engine — the same engine VS
 * Code uses) and asserts, scope by scope, that:
 * - the injection rules land on the expected tokens (top-level keys,
 *   second-layer element keys, attribute keys, enum values, ${VAR}), and
 * - the bundled base YAML grammar is unaffected (comments, strings, numbers,
 *   booleans, mapping keys still get their own scopes).
 *
 * Run with `npm test`.
 */
import { describe, test, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as vscodeTextmate from "vscode-textmate";
import * as oniguruma from "vscode-oniguruma";

import { SAMPLE_GRAMMAR_TEST } from "@test/samples";

const repo = path.join(__dirname, "..", "..", "..");

/**
 * Load both grammars into a Registry (getInjections — not `injections` — is
 * what wires the injection grammar into the base grammar in vscode-textmate)
 * and tokenize the sample line by line, collecting every token text per scope.
 * @param sampleText The document text to tokenize.
 * @returns A map of scope -> set of distinct token texts.
 */
async function tokenize(
  sampleText: string,
): Promise<Record<string, Set<string>>> {
  await oniguruma.loadWASM(
    fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"))
      .buffer,
  );
  const onigLib = Promise.resolve({
    createOnigScanner: (patterns: string[]) =>
      new oniguruma.OnigScanner(patterns),
    createOnigString: (s: string) => new oniguruma.OnigString(s),
  });
  const registry = new vscodeTextmate.Registry({
    onigLib,
    getInjections: (scopeName: string) =>
      scopeName === "source.docker-compose" ? ["injection.docker-compose"] : [],
    loadGrammar: (
      scopeName: string,
    ): Promise<vscodeTextmate.IRawGrammar | null> => {
      if (scopeName === "source.docker-compose") {
        return Promise.resolve(
          vscodeTextmate.parseRawGrammar(
            fs.readFileSync(
              path.join(repo, "syntaxes/yaml.tmLanguage.json"),
              "utf8",
            ),
            "yaml.tmLanguage.json",
          ),
        );
      }
      if (scopeName === "injection.docker-compose") {
        return Promise.resolve(
          vscodeTextmate.parseRawGrammar(
            fs.readFileSync(
              path.join(repo, "syntaxes/docker-compose.tmLanguage.json"),
              "utf8",
            ),
            "docker-compose.tmLanguage.json",
          ),
        );
      }
      return Promise.resolve(null);
    },
  });
  const grammar = await registry.loadGrammar("source.docker-compose");
  if (!grammar) throw new Error("source.docker-compose grammar failed to load");
  let ruleStack = vscodeTextmate.INITIAL;
  const found: Record<string, Set<string>> = {};
  for (const line of sampleText.split(/\r?\n/)) {
    const result = grammar.tokenizeLine(line, ruleStack);
    ruleStack = result.ruleStack;
    for (const token of result.tokens) {
      const text = line.slice(token.startIndex, token.endIndex);
      for (const scope of token.scopes) {
        (found[scope] = found[scope] || new Set<string>()).add(text);
      }
    }
  }
  return found;
}

describe("Test Compose grammar tokenization", async () => {
  const found = await tokenize(SAMPLE_GRAMMAR_TEST);
  const checks: Array<[string, string[]]> = [
    [
      "keyword.control.docker-compose",
      ["version", "services", "networks", "volumes", "name", "x-common"],
    ],
    ["entity.name.type.docker-compose", ["web", "db", "frontend", "data"]],
    [
      "entity.name.function.docker-compose",
      [
        "restart",
        "environment",
        "image",
        "build",
        "ports",
        "depends_on",
        "healthcheck",
        "volumes",
        "networks",
        "deploy",
        "driver",
        "external",
      ],
    ],
    [
      "constant.character.docker-compose",
      [
        "context",
        "dockerfile",
        "target",
        "condition",
        "test",
        "interval",
        "replicas",
        "resources",
        "limits",
        "memory",
        "aliases",
      ],
    ],
    [
      "constant.character.set.regexp.docker-compose",
      ["always", "unless-stopped", "service_healthy"],
    ],
    ["variable.other.docker-compose", ["${HOME}"]],
  ];

  for (const [scope, needles] of checks) {
    const got = found[scope] || new Set<string>();
    const missing = needles.filter((n) => !got.has(n));

    test(`Compose injection scope -> ${scope}: Got ${got.size}/${needles.length} distinct tokens`, () => {
      expect(missing, `Missing: ${missing.join(", ")}`).toHaveLength(0);
    });
  }
});

describe("Test YAML grammar tokenization", async () => {
  const found = await tokenize(SAMPLE_GRAMMAR_TEST);

  test("YAML scope -> comments still highlighted", () => {
    const commentTokens = [
      ...(found["comment.line.number-sign.docker-compose"] ||
        new Set<string>()),
    ];
    expect(commentTokens).toContain(" docker-compose syntax test");
  });

  test("YAML scope -> double-quoted strings still highlighted", () => {
    const stringDoubleQuotedTokens = [
      ...(found["string.quoted.double.docker-compose"] || new Set<string>()),
    ];
    expect(stringDoubleQuotedTokens).toContain("8080:80");
    expect(stringDoubleQuotedTokens).toContain("CMD");
  });

  test("YAML scope -> single-quoted strings still highlighted", () => {
    const stringSingleQuotedTokens = [
      ...(found["string.quoted.single.docker-compose"] || new Set<string>()),
    ];
    expect(stringSingleQuotedTokens).toContain("3.9");
  });

  test("YAML scope -> numbers still highlighted", () => {
    const numberTokens = [
      ...(found["constant.numeric.integer.docker-compose"] ||
        new Set<string>()),
    ];
    expect(numberTokens).toContain("3");
  });

  test("YAML scope -> booleans still highlighted", () => {
    const booleanTokens = [
      ...(found["constant.language.boolean.docker-compose"] ||
        new Set<string>()),
    ];
    expect(booleanTokens).toContain("true");
  });

  test("YAML scope -> mapping keys still highlighted", () => {
    const booleanTokens = [
      ...(found["entity.name.tag.docker-compose"] || new Set<string>()),
    ];
    expect(booleanTokens).toContain("db");
  });
});

describe("Test entity.name.type.docker-compose scope", async () => {
  const found = await tokenize(SAMPLE_GRAMMAR_TEST);

  test("element keys: second-layer service/network resolve to element scoped", () => {
    const elementKeys = [
      ...(found["entity.name.type.docker-compose"] || new Set<string>()),
    ];
    expect(elementKeys).toEqual(["web", "db", "frontend", "data"]);
    expect(elementKeys).not.toContain("image");
    expect(elementKeys).not.toContain("context");
    expect(elementKeys).not.toContain("deploy");
  });

  test("attribute keys: second-layer attribute keys resolve to attribute scope (include-order precedence)", () => {
    const elementKeys = [
      ...(found["entity.name.type.docker-compose"] || new Set<string>()),
    ];
    const attributeKeys = [
      ...(found["entity.name.function.docker-compose"] || new Set<string>()),
    ];
    expect(attributeKeys).toContain("restart");
    expect(attributeKeys).toContain("environment");
    expect(elementKeys).not.toContain("restart");
  });
});

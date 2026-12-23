/**
 * Tests for the grammar wiring (syntaxes/*.tmLanguage.json).
 *
 * Tokenizes representative compose files with the real TextMate engine
 * (vscode-textmate + the Oniguruma WASM regex engine — the same engine VS
 * Code uses) and asserts, scope by scope, that:
 * - the Compose injection rules land on the expected tokens in the plain
 *   language (top-level keys, second-layer element keys, attribute keys,
 *   enum values, ${VAR}),
 * - the bundled base YAML grammar is unaffected (comments, strings, numbers,
 *   booleans, mapping keys still get their own scopes),
 * - the Jinja language (its own wrapper grammar with root scope
 *   `source.jinja-docker-compose`) gets both the Compose keyword scopes AND
 *   the Jinja token scopes ({{ }} / {% %} / {# #}), and
 * - the Jinja injection never leaks into plain docker-compose documents.
 *
 * Run with `npm test`.
 */
import { describe, test, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as vscodeTextmate from "vscode-textmate";
import * as oniguruma from "vscode-oniguruma";

import {
  SAMPLE_GRAMMAR_TEST,
  SAMPLE_GRAMMAR_TEST_JINJA,
  SAMPLE_GRAMMAR_TEST_PLAIN_WITH_JINJA_TEXT,
} from "@test/samples";

const repo = path.join(__dirname, "..", "..", "..");

/** scopeName -> grammar file, mirroring the `contributes.grammars` entries. */
const GRAMMAR_FILES: Record<string, string> = {
  "source.docker-compose": "syntaxes/external/yaml.tmLanguage.json",
  "source.dc-jinja-embedding": "syntaxes/external/jinja.tmLanguage.json",
  "injection.docker-compose":
    "syntaxes/docker-compose/docker-compose.tmLanguage.json",
  "source.jinja-docker-compose":
    "syntaxes/docker-compose/jinja-docker-compose.tmLanguage.json",
  "injection.jinja-docker-compose.jinja-template":
    "syntaxes/docker-compose/jinja-template.tmLanguage.json",
};

/**
 * Load all four grammars into a Registry (getInjections — not `injections` —
 * is what wires the injection grammars into their target scopes, exactly like
 * VS Code resolves `injectTo`) and tokenize the sample line by line,
 * collecting every token text per scope.
 * @param sampleText The document text to tokenize.
 * @param rootScope Root scope of the language mode to tokenize under.
 * @returns A map of scope -> set of distinct token texts.
 */
async function tokenize(
  sampleText: string,
  rootScope: keyof typeof GRAMMAR_FILES,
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
    getInjections: (scopeName: string) => {
      if (scopeName === "source.docker-compose") {
        return ["injection.docker-compose"];
      }
      if (scopeName === "source.jinja-docker-compose") {
        // The Compose keyword injection must also target the Jinja wrapper
        // scope: the wrapper includes the base grammar without keeping its
        // scope name on the token stack.
        return [
          "injection.docker-compose",
          "injection.jinja-docker-compose.jinja-template",
        ];
      }
      return [];
    },
    loadGrammar: (
      scopeName: string,
    ): Promise<vscodeTextmate.IRawGrammar | null> => {
      const file = GRAMMAR_FILES[scopeName];
      if (!file) return Promise.resolve(null);
      return Promise.resolve(
        vscodeTextmate.parseRawGrammar(
          fs.readFileSync(path.join(repo, file), "utf8"),
          file,
        ),
      );
    },
  });
  const grammar = await registry.loadGrammar(rootScope);
  if (!grammar) throw new Error(`${rootScope} grammar failed to load`);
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
  const found = await tokenize(SAMPLE_GRAMMAR_TEST, "source.docker-compose");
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
  const found = await tokenize(SAMPLE_GRAMMAR_TEST, "source.docker-compose");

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
  const found = await tokenize(SAMPLE_GRAMMAR_TEST, "source.docker-compose");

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

describe("Test Jinja grammar tokenization (jinja mode)", async () => {
  const found = await tokenize(
    SAMPLE_GRAMMAR_TEST_JINJA,
    "source.jinja-docker-compose",
  );

  test("Jinja expressions get the template expression scopes", () => {
    expect(found["meta.template.expression.jinja"] || new Set()).toEqual(
      new Set([" ", "{{", "version", "}}", "count", "restart_policy"]),
    );
    expect(found["variable.other.jinja"] || new Set()).toEqual(
      new Set(["version", "count", "debug", "restart_policy"]),
    );
    expect(
      found["punctuation.section.embedded.begin.jinja"] || new Set(),
    ).toContain("{{");
    expect(
      found["punctuation.section.embedded.end.jinja"] || new Set(),
    ).toContain("}}");
  });

  test("Jinja statements get the template statement scopes", () => {
    expect(found["meta.template.statement.jinja"] || new Set()).toEqual(
      new Set([" ", "{%", "if", "debug", "%}", "endif"]),
    );
    expect(found["keyword.control.jinja"] || new Set()).toEqual(
      new Set(["if", "endif"]),
    );
    expect(
      found["punctuation.section.embedded.begin.jinja"] || new Set(),
    ).toContain("{%");
    expect(
      found["punctuation.section.embedded.end.jinja"] || new Set(),
    ).toContain("%}");
  });

  test("Jinja comments get the block comment scopes", () => {
    expect(found["comment.block.jinja"] || new Set()).toEqual(
      new Set(["{#", " inline comment ", "#}"]),
    );
    expect(found["punctuation.definition.comment.jinja"] || new Set()).toEqual(
      new Set(["{#", "#}"]),
    );
  });
});

describe("Test Compose keyword scopes in jinja mode", async () => {
  const found = await tokenize(
    SAMPLE_GRAMMAR_TEST_JINJA,
    "source.jinja-docker-compose",
  );

  test("top-level Compose keywords still highlighted", () => {
    const got = found["keyword.control.docker-compose"] || new Set();
    expect(got).toContain("services");
  });

  test("element and attribute keys still highlighted", () => {
    const elementKeys = found["entity.name.type.docker-compose"] || new Set();
    const attributeKeys =
      found["entity.name.function.docker-compose"] || new Set();
    expect(elementKeys).toContain("web");
    expect(attributeKeys).toContain("image");
    expect(attributeKeys).toContain("replicas");
    expect(attributeKeys).toContain("restart");
    expect(attributeKeys).toContain("environment");
  });

  test("base YAML scopes still highlighted", () => {
    const comments =
      found["comment.line.number-sign.docker-compose"] || new Set();
    expect(comments).toContain(" jinja docker-compose syntax test");
  });
});

describe("Test jinja scopes never leak into plain docker-compose", async () => {
  const found = await tokenize(
    SAMPLE_GRAMMAR_TEST_PLAIN_WITH_JINJA_TEXT,
    "source.docker-compose",
  );

  test("no jinja scope appears anywhere in plain-mode tokenization", () => {
    const jinjaScopes = Object.keys(found).filter((scope) =>
      scope.includes("jinja"),
    );
    expect(jinjaScopes).toEqual([]);
  });

  test("the {{ version }} text is tokenized as a plain unquoted string", () => {
    const plainStrings =
      found["string.unquoted.plain.out.docker-compose"] || new Set();
    expect(plainStrings).toContain("ginx:{{ version }}");
  });
});

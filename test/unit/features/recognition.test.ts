/**
 * Tests for document recognition: isComposeDocument (language id + file-name
 * matching), the opt-in dockerComposeSyntax.includeYml mode (.yml files
 * validated on config change, hover support, diagnostics cleared when the
 * setting is turned off), the registered document selector and the globs
 * duplicated in package.json.
 *
 * Unlike diagnostic.test.ts, these tests run the real activate() so the
 * configuration-change listeners and provider registrations are wired up.
 * The vscode API is stubbed by the shared mock in @test/mocks/vscode.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";

import { activate, isComposeDocument } from "@src/extension";
import { recognizeComposeDocument } from "@src/lib/config";
import { composeSelector } from "@src/lib/documentSelector";
import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { HoverProvider } from "@src/features/hover/hoverProvider";
import {
  COMPOSE_FILE_GLOBS,
  COMPOSE_FILENAME_PATTERN,
  COMPOSE_JINJA_FILE_GLOBS,
  JINJA_LANGUAGE_ID,
} from "@src/lib/constants";
import { SAMPLE_EXTENSION } from "@test/samples";
import { fakeDoc, fileUri } from "@test/stub";
import manifest from "@root/package.json";
import {
  Position,
  configListeners,
  settings,
  storedDiagnostics,
  textDocuments,
} from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");

const badUnknownProp = "services:\n  web:\n    image: nginx\n    imag: bad\n";

// Activation context good enough for activate() to pick the bundled schema.
const context = {
  subscriptions: [] as unknown[],
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

beforeAll(() => {
  activate(context as unknown as Parameters<typeof activate>[0]);
});

// .yml documents (opt-in dockerComposeSyntax.includeYml, off by default).
const ymlDoc = (text: string, extra: Record<string, unknown> = {}) =>
  fakeDoc(
    text,
    Object.assign(
      {
        languageId: "yaml",
        fileName: "/proj/docker-compose.yml",
        uri: fileUri("/proj/docker-compose.yml"),
      },
      extra,
    ),
  );
// Fire the configuration-change listeners the stub recorded during activate().
// Faithful to the real ConfigurationChangeEvent: affectsConfiguration(section)
// is true for the changed setting AND for every parent section it lives in.
const configChange = (key: string) =>
  configListeners.forEach((l) =>
    l({
      affectsConfiguration: (k: string) => key === k || key.startsWith(`${k}.`),
    }),
  );

describe("recognition", () => {
  const diagnosticProvider = DiagnosticProvider.getInstance();
  const hoverProvider = new HoverProvider(SchemaProvider.getInstance());

  test(".yml: not a compose file by default", () => {
    expect(isComposeDocument(ymlDoc(SAMPLE_EXTENSION))).toBeNull();
  });

  test(".yml: compose file with includeYml", () => {
    settings.includeYml = true;
    try {
      expect(isComposeDocument(ymlDoc(SAMPLE_EXTENSION))).not.toBeNull();
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: compose.prod.yml and docker-compose-dev.yml match with includeYml", () => {
    settings.includeYml = true;
    try {
      const matched = [
        "/p/compose.prod.yml",
        "/p/docker-compose-dev.yml",
        "/p/compose.yml",
      ].every(
        (f) =>
          isComposeDocument(ymlDoc(SAMPLE_EXTENSION, { fileName: f })) !== null,
      );
      expect(matched).toBe(true);
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: composer.yml and other.yml still rejected", () => {
    settings.includeYml = true;
    try {
      const rejected = [
        "/p/composer.yml",
        "/p/other.yml",
        "/p/composes.yml",
      ].every(
        (f) =>
          isComposeDocument(ymlDoc(SAMPLE_EXTENSION, { fileName: f })) === null,
      );
      expect(rejected).toBe(true);
    } finally {
      delete settings.includeYml;
    }
  });

  test(".yml: validated with includeYml", () => {
    settings.includeYml = true;
    try {
      diagnosticProvider.validateDocument(ymlDoc(badUnknownProp));
      expect(
        storedDiagnostics.get("/proj/docker-compose.yml") ?? [],
      ).not.toHaveLength(0);
    } finally {
      delete settings.includeYml;
      storedDiagnostics.delete("/proj/docker-compose.yml");
    }
  });

  test("includeYml on -> open .yml document validated", () => {
    const openYml = ymlDoc(badUnknownProp);
    textDocuments.push(openYml);
    storedDiagnostics.delete("/proj/docker-compose.yml");
    settings.includeYml = true;
    configChange("dockerComposeSyntax.includeYml");
    expect(
      storedDiagnostics.get("/proj/docker-compose.yml") ?? [],
    ).not.toHaveLength(0);
  });

  test("includeYml off -> its diagnostics cleared", () => {
    settings.includeYml = false;
    configChange("dockerComposeSyntax.includeYml");
    expect(storedDiagnostics.has("/proj/docker-compose.yml")).toBe(false);
    textDocuments.length = 0;
  });

  test("hover on a .yml file: nothing without includeYml", () => {
    const hoverText = "services:\n  web:\n    image: nginx\n";
    const hoverDoc = (extra: Record<string, unknown>) =>
      ymlDoc(
        hoverText,
        Object.assign(
          { version: 1, offsetAt: () => hoverText.indexOf("image") + 1 },
          extra,
        ),
      );
    const at = new Position(2, 5);
    expect(
      hoverProvider.provideHover(
        hoverDoc({}),
        at as unknown as Parameters<typeof hoverProvider.provideHover>[1],
      ),
    ).toBeNull();
  });

  test("hover on a .yml file: works with includeYml", () => {
    const hoverText = "services:\n  web:\n    image: nginx\n";
    const hoverDoc = {
      ...ymlDoc(hoverText, {
        version: 1,
        offsetAt: () => hoverText.indexOf("image") + 1,
      }),
    };
    hoverDoc.uri = {
      fsPath: "/proj/docker-compose.yml",
      scheme: "file",
      toString: () => "file:///proj/docker-compose.yml",
    } as unknown as typeof hoverDoc.uri;
    settings.includeYml = true;
    try {
      expect(
        hoverProvider.provideHover(
          hoverDoc,
          new Position(2, 5) as unknown as Parameters<
            typeof hoverProvider.provideHover
          >[1],
        ),
      ).not.toBeNull();
    } finally {
      delete settings.includeYml;
    }
  });

  test("selector lists the .yml globs (language yaml)", () => {
    const selector = composeSelector() as Array<{
      language?: string;
      pattern?: string;
    }>;
    expect(
      selector.some(
        (e) => e.language === "yaml" && e.pattern === "**/docker-compose.yml",
      ),
    ).toBe(true);
  });

  test("selector selects the dedicated jinja-docker-compose language", () => {
    const selector = composeSelector() as Array<{
      language?: string;
      pattern?: string;
    }>;
    expect(
      selector.some((e) => e.language === JINJA_LANGUAGE_ID && !e.pattern),
    ).toBe(true);
  });

  test("isComposeDocument: docker-compose language id", () => {
    expect(isComposeDocument(fakeDoc(SAMPLE_EXTENSION))).not.toBeNull();
  });

  test("isComposeDocument: jinja-docker-compose language id", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, { languageId: JINJA_LANGUAGE_ID }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: yaml language but compose file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/docker-compose.override.yaml",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: yaml language, .j2 template file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/compose.prod.yaml.j2",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: .yml files are not matched (yaml-only recognition)", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/docker-compose.yml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: yaml language, compose.dev.yaml file name", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "compose.dev.yaml",
        }),
      ),
    ).not.toBeNull();
  });

  test("isComposeDocument: composer.yaml is not a compose file", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/composer.yaml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: unrelated yaml file rejected", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/a/b/pipeline.yml",
        }),
      ),
    ).toBeNull();
  });

  test("isComposeDocument: unrelated language and file name rejected", () => {
    expect(
      isComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "json",
          fileName: "/a/b/data.json",
        }),
      ),
    ).toBeNull();
  });

  test("package.json filenamePatterns == COMPOSE_FILE_GLOBS", () => {
    // The globs are duplicated in package.json (which cannot import TS): they
    // must stay in sync with COMPOSE_FILE_GLOBS.
    const filenamePatterns: string[] =
      manifest.contributes.languages[0].filenamePatterns;
    expect([...filenamePatterns].sort()).toEqual(
      [...COMPOSE_FILE_GLOBS].sort(),
    );
  });

  test("package.json yamlValidation globs == COMPOSE_FILE_GLOBS without .j2", () => {
    // (templates are not validated)
    const fileMatch: string[] =
      manifest.contributes.yamlValidation[0].fileMatch;
    expect([...fileMatch].sort()).toEqual(
      COMPOSE_FILE_GLOBS.filter((g: string) => !g.endsWith(".j2")).sort(),
    );
  });

  test("package.json declares the jinja-docker-compose language for .j2 files", () => {
    const jinjaLanguage = manifest.contributes.languages.find(
      (l: { id: string }) => l.id === JINJA_LANGUAGE_ID,
    );
    expect(jinjaLanguage).toBeDefined();
    expect([...(jinjaLanguage?.filenamePatterns as string[])].sort()).toEqual(
      [...COMPOSE_JINJA_FILE_GLOBS].sort(),
    );
    expect(jinjaLanguage?.aliases).toContain("Jinja Docker Compose");
    // The .j2 patterns must NOT be claimed by the plain language anymore.
    const plainPatterns: string[] =
      manifest.contributes.languages[0].filenamePatterns;
    expect(plainPatterns.some((g: string) => g.endsWith(".j2"))).toBe(false);
  });

  test("package.json maps the jinja language onto its own wrapper grammar", () => {
    const jinjaGrammar = manifest.contributes.grammars.find(
      (g: { language?: string }) => g.language === JINJA_LANGUAGE_ID,
    );
    expect(jinjaGrammar).toBeDefined();
    expect(jinjaGrammar?.scopeName).toBe("source.jinja-docker-compose");
    expect(jinjaGrammar?.path).toBe(
      "./syntaxes/docker-compose/jinja-docker-compose.tmLanguage.json",
    );
  });

  test("package.json wires the Jinja injection only onto the jinja root scope", () => {
    const jinjaInjection = manifest.contributes.grammars.find(
      (g: { scopeName?: string }) =>
        g.scopeName === "injection.jinja-docker-compose.jinja-template",
    );
    expect(jinjaInjection).toBeDefined();
    expect(jinjaInjection?.injectTo).toEqual(["source.jinja-docker-compose"]);
    expect(jinjaInjection?.path).toBe(
      "./syntaxes/docker-compose/jinja-template.tmLanguage.json",
    );
  });

  test("package.json wires the Compose keyword injection onto both language modes", () => {
    const composeInjection = manifest.contributes.grammars.find(
      (g: { scopeName?: string }) => g.scopeName === "injection.docker-compose",
    );
    expect(composeInjection?.injectTo).toEqual([
      "source.docker-compose",
      "source.jinja-docker-compose",
    ]);
  });

  test("the Compose injection grammar matches both root scopes", () => {
    const raw = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "syntaxes/docker-compose/docker-compose.tmLanguage.json",
        ),
        "utf8",
      ),
    ) as { injectionSelector?: string };
    expect(raw.injectionSelector).toBe(
      "L:source.docker-compose, L:source.jinja-docker-compose",
    );
  });

  test("the Jinja wrapper grammar includes the compose base grammar", () => {
    const raw = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "syntaxes/docker-compose/jinja-docker-compose.tmLanguage.json",
        ),
        "utf8",
      ),
    ) as { scopeName?: string; patterns?: Array<{ include?: string }> };
    expect(raw.scopeName).toBe("source.jinja-docker-compose");
    expect(raw.patterns?.map((p) => p.include)).toEqual([
      "source.docker-compose",
    ]);
  });

  test("every glob, instantiated, matches COMPOSE_FILENAME_PATTERN", () => {
    expect(
      COMPOSE_FILE_GLOBS.every((g: string) =>
        COMPOSE_FILENAME_PATTERN.test(
          g.replace(/\*\*\//g, "").replace(/\*/g, "prod"),
        ),
      ),
    ).toBe(true);
  });
});

describe("recognizeComposeDocument (mode + reason)", () => {
  test("plain language mode -> mode 'plain' and the language reason", () => {
    expect(recognizeComposeDocument(fakeDoc(SAMPLE_EXTENSION))).toEqual({
      mode: "plain",
      reason: "language mode docker-compose selected",
    });
  });

  test("Jinja language mode -> mode 'jinja'", () => {
    expect(
      recognizeComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, { languageId: JINJA_LANGUAGE_ID }),
      ),
    ).toEqual({
      mode: "jinja",
      reason: "language mode jinja-docker-compose selected",
    });
  });

  test("file-name fallback -> mode 'plain' and the file-name reason", () => {
    expect(
      recognizeComposeDocument(
        fakeDoc(SAMPLE_EXTENSION, {
          languageId: "yaml",
          fileName: "/p/compose.yaml",
        }),
      ),
    ).toEqual({ mode: "plain", reason: "file name match (compose.yaml)" });
  });

  test("non-compose document -> null", () => {
    expect(
      recognizeComposeDocument(
        fakeDoc("x = 1\n", {
          languageId: "python",
          fileName: "/p/main.py",
        }),
      ),
    ).toBeNull();
  });
});

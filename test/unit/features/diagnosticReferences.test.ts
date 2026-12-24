/**
 * Tests for the cross-reference diagnostics: a service name under
 * `depends_on`, a network name under `networks`, or a config/secret name
 * that resolves to no top-level key gets a warning (docker compose fails
 * the project at load time on all three); named volumes never warn (compose
 * creates them on first use), the implicit `default` network is fine, files
 * with a top-level `include:` are skipped, and templated names are skipped
 * in the Jinja mode.
 *
 * Diagnostics come from the real DiagnosticProvider on fake documents, as
 * validation does; each test uses a distinct URI (the AST cache is keyed by
 * URI).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as path from "path";

import { DiagnosticProvider } from "@src/features/diagnostic/diagnosticProvider";
import { SchemaProvider } from "@src/schema/schemaProvider";
import { fakeDoc, fileUri } from "@test/stub";
import { Diagnostic } from "@test/mocks/vscode";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const repo = path.resolve(__dirname, "..", "..", "..");
const schemaProvider = SchemaProvider.getInstance();

// Activation context good enough for loadValidator() to pick the bundled schema.
const context = {
  asAbsolutePath: (p: string) => path.join(repo, p),
  globalState: { get: () => undefined, update: async () => {} },
};

beforeAll(() => {
  schemaProvider.loadValidator(
    context as unknown as Parameters<typeof schemaProvider.loadValidator>[0],
  );
});

const diagnosticProvider = DiagnosticProvider.getInstance();

const docFor = (name: string, text: string) =>
  fakeDoc(text, { uri: fileUri(`/proj/${name}/compose.yaml`) });

/** The warning diagnostics of a document (source-stamped by the provider). */
const validate = (name: string, text: string): Diagnostic[] =>
  diagnosticProvider.validateText(docFor(name, text));

const warnings = (name: string, text: string): Diagnostic[] =>
  validate(name, text).filter((d) => d.message.startsWith("Unknown "));

const SERVICE_REF_TEXT = `services:
  web:
    image: nginx
    depends_on:
      - db
      - nosuch
  db:
    image: postgres
`;

describe("cross-reference diagnostics", () => {
  test("an unknown depends_on service warns, on the exact ref token", () => {
    const warnings_ = warnings("ref-diag-svc", SERVICE_REF_TEXT);
    expect(warnings_).toHaveLength(1);
    expect(warnings_[0].message).toBe(
      "Unknown service 'nosuch': no matching entry under 'services'",
    );
    const document = docFor("ref-diag-svc", SERVICE_REF_TEXT);
    const at = (position: { line: number; character: number }) =>
      document.offsetAt(
        position as unknown as Parameters<typeof document.offsetAt>[0],
      );
    expect(
      SERVICE_REF_TEXT.slice(
        at(warnings_[0].range.start),
        at(warnings_[0].range.end),
      ),
    ).toBe("nosuch");
  });

  test("an unknown network warns, but the implicit default does not", () => {
    const warnings_ = warnings(
      "ref-diag-net",
      `services:
  web:
    image: nginx
    networks:
      - frontend
      - default
  db:
    image: postgres
    networks: [nosuchnet]
`,
    );
    expect(warnings_).toHaveLength(2);
    expect(warnings_[0].message).toBe(
      "Unknown network 'frontend': no matching entry under 'networks'",
    );
    expect(warnings_[1].message).toBe(
      "Unknown network 'nosuchnet': no matching entry under 'networks'",
    );
  });

  test("unknown configs/secrets warn, defined ones and volumes do not", () => {
    const warnings_ = warnings(
      "ref-diag-cfg",
      `services:
  web:
    image: nginx
    configs:
      - httpd
      - source: missing
        target: /x
    secrets:
      - token
    volumes:
      - neverdeclared:/var/lib/data
  db:
    image: postgres
configs:
  httpd:
    file: ./httpd.conf
secrets:
  token:
    file: ./token.txt
`,
    );
    expect(warnings_.map((d) => d.message)).toEqual([
      "Unknown config 'missing': no matching entry under 'configs'",
    ]);
  });

  test("fully wired references produce no warnings", () => {
    expect(
      warnings(
        "ref-diag-ok",
        `services:
  web:
    image: nginx
    depends_on: [db]
    networks: [frontend]
  db:
    image: postgres
networks:
  frontend:
`,
      ),
    ).toEqual([]);
  });

  test("a top-level include: skips reference warnings (external definitions)", () => {
    const text = SERVICE_REF_TEXT.replace(
      "services:",
      "include:\n  - compose.other.yaml\nservices:",
    );
    expect(warnings("ref-diag-include", text)).toEqual([]);
  });

  test("schema errors are still reported alongside reference warnings", () => {
    const diags = validate(
      "ref-diag-mixed",
      `services:
  web:
    image: nginx
    depends_on: [nosuch]
    deploy:
      replicas: true
`,
    );
    expect(diags.some((d) => d.message.startsWith("Unknown "))).toBe(true);
    expect(
      diags.some(
        (d) =>
          !d.message.startsWith("Unknown ") && !d.message.includes("version"),
      ),
    ).toBe(true);
  });

  test("templated reference names are skipped in the Jinja mode", () => {
    const text = `services:
  web:
    image: nginx
    depends_on:
      - "{{ svc }}"
`;
    const document = fakeDoc(text, {
      languageId: "jinja-docker-compose",
      uri: fileUri("/proj/ref-diag-jinja/compose.yaml"),
    });
    const diags = diagnosticProvider.validateText(document) as Diagnostic[];
    expect(diags.filter((d) => d.message.startsWith("Unknown "))).toEqual([]);
  });
});

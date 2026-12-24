/**
 * Tests for the compose cross-reference logic (lib/compose/composeRefs):
 * collecting every service->services/networks/volumes/configs/secrets
 * reference (all syntax shapes, merge keys included), resolving a cursor
 * offset to the reference it sits on, and checking whether a reference
 * resolves to a top-level definition. Pure logic, no vscode dependency.
 */
import { describe, expect, test, vi } from "vitest";
import * as YAML from "yaml";

import {
  collectComposeRefs,
  definitionAtOffset,
  definitionOfName,
  isValidRefName,
  refAtOffset,
  refNameOffsets,
  refMustExist,
  refTargetExists,
} from "@src/lib/compose/composeRefs";
import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";
import type { ComposeRef } from "@src/lib/compose/composeRefs";

vi.mock("vscode", async () => {
  const { createVscodeStub } = await import("@test/mocks/vscode");
  return createVscodeStub();
});

const parse = (text: string): YAML.Document.Parsed =>
  YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);

const names = (text: string): string[] =>
  collectComposeRefs(parse(text)).map((ref) => `${ref.kind}:${ref.name}`);

describe("collectComposeRefs", () => {
  test("collects refs from every ref-bearing key and syntax shape", () => {
    const refs = names(`services:
  web:
    depends_on: [db, cache]
    networks:
      frontend:
        aliases: [web]
    configs:
      - httpd
      - source: site
        target: /etc/site.conf
    secrets:
      - token
    volumes:
      - dbdata:/var/lib/mysql
      - pgdata:/var/lib/postgresql/data:ro
  db:
    image: postgres
    networks: [extra]
`);
    expect(refs).toEqual([
      "service:db",
      "service:cache",
      "network:frontend",
      "config:httpd",
      "config:site",
      "secret:token",
      "volume:dbdata",
      "volume:pgdata",
      "network:extra",
    ]);
  });

  test("merge keys: refs inherited through << are collected", () => {
    const refs = names(`x-common: &common
  networks:
    - backend
  depends_on:
    db:
      condition: service_healthy
services:
  web:
    <<: *common
  db:
    image: postgres
`);
    expect(refs).toEqual(["network:backend", "service:db"]);
  });

  test("bind mounts, anonymous mounts and variables are not volume refs", () => {
    const refs = names(`services:
  web:
    volumes:
      - ./site:/usr/share/nginx/html:ro
      - /abs/path:/x
      - /y
      - C:\\data:/x
      - \${VOLUME}:/var/lib/data
      - type: bind
        source: ./src
        target: /src
      - type: tmpfs
        target: /tmp
      - type: volume
        source: pgdata
        target: /data
`);
    expect(refs).toEqual(["volume:pgdata"]);
  });

  test("services without ref-bearing keys produce nothing", () => {
    expect(names("services:\n  web:\n    image: nginx\n")).toEqual([]);
  });

  test("a document without services produces nothing", () => {
    expect(names("networks:\n  frontend:\n")).toEqual([]);
  });
});

describe("refMustExist", () => {
  test("volumes are auto-created, every other kind must exist", () => {
    expect(refMustExist("volume")).toBe(false);
    expect(refMustExist("service")).toBe(true);
    expect(refMustExist("network")).toBe(true);
    expect(refMustExist("config")).toBe(true);
    expect(refMustExist("secret")).toBe(true);
  });
});

describe("refTargetExists", () => {
  const TEXT = `services:
  web:
    depends_on: [db]
  db:
    image: postgres
networks:
  backend:
volumes:
  dbdata:
configs:
  httpd:
    file: ./httpd.conf
`;
  const doc = parse(TEXT);

  test("a name present under its top-level section resolves", () => {
    const [serviceRef] = collectComposeRefs(doc);
    expect(refTargetExists(doc, serviceRef)).toBe(true);
  });

  test("a name missing from its section does not resolve", () => {
    const { node, ...rest } = collectComposeRefs(doc)[0];
    expect(refTargetExists(doc, { ...rest, name: "nope", node })).toBe(false);
  });

  test("the implicit default network always resolves", () => {
    const [serviceRef] = collectComposeRefs(doc);
    expect(
      refTargetExists(doc, { ...serviceRef, kind: "network", name: "default" }),
    ).toBe(true);
  });

  test("an absent top-level section resolves nothing (except default)", () => {
    const empty = parse("services:\n  web:\n    image: nginx\n");
    const [serviceRef] = collectComposeRefs(doc);
    expect(
      refTargetExists(empty, { ...serviceRef, kind: "network", name: "x" }),
    ).toBe(false);
  });
});

describe("refAtOffset", () => {
  const TEXT = `services:
  web:
    depends_on:
      - db
    networks:
      frontend:
        aliases: [web]
    configs:
      - source: httpd
        target: /etc/site.conf
    volumes:
      - dbdata:/var/lib/mysql
      - type: bind
        source: ./src
      - type: volume
        source: pgdata
        target: /data
networks:
  frontend:
volumes:
  dbdata:
  pgdata:
`;
  const doc = parse(TEXT);

  /** The ref under the cursor, identified by the nth occurrence of `needle`. */
  const refOn = (needle: string, occurrence = 1) => {
    let index = -1;
    for (let i = 0; i < occurrence; i++) {
      index = TEXT.indexOf(needle, index + 1);
    }
    expect(index, `not found: ${needle} #${occurrence}`).toBeGreaterThanOrEqual(
      0,
    );
    return refAtOffset(doc, index);
  };

  test("a depends_on list entry resolves to its service", () => {
    expect(refOn("db", 1)).toMatchObject({ kind: "service", name: "db" });
  });

  test("a networks map key resolves to its network (anywhere in the pair)", () => {
    expect(refOn("frontend", 1)).toMatchObject({
      kind: "network",
      name: "frontend",
    });
    expect(refOn("aliases", 1)).toMatchObject({
      kind: "network",
      name: "frontend",
    });
  });

  test("a configs long-syntax source resolves to its config", () => {
    expect(refOn("httpd", 1)).toMatchObject({ kind: "config", name: "httpd" });
  });

  test("a short-syntax volume mount resolves to its named volume", () => {
    expect(refOn("dbdata:/", 1)).toMatchObject({
      kind: "volume",
      name: "dbdata",
    });
  });

  test("a long-syntax volume source resolves only for volume types", () => {
    // type: bind -> source ./src is a path, not a reference.
    expect(refOn("./src", 1)).toBeNull();
    expect(refOn("pgdata", 1)).toMatchObject({
      kind: "volume",
      name: "pgdata",
    });
  });

  test("other long-syntax keys (target) do not resolve", () => {
    expect(refOn("/etc/site.conf", 1)).toBeNull();
    expect(refOn("/data", 1)).toBeNull();
  });

  test("cursors outside ref collections resolve to nothing", () => {
    expect(refOn("web:", 1)).toBeNull();
    expect(refOn("depends_on", 1)).toBeNull();
    expect(refOn("services:", 1)).toBeNull();
    expect(refOn("networks:", 2)).toBeNull();
  });
});

describe("definitionAtOffset", () => {
  const TEXT = `services:
  web:
    image: nginx
  db: {}
networks:
  frontend: {}
volumes:
  pgdata: {}
`;

  const defOn = (needle: string): unknown => {
    const offset = TEXT.indexOf(needle) + 1;
    const def = definitionAtOffset(parse(TEXT), offset);
    return def && { kind: def.kind, name: def.name };
  };

  test("cursor on a service key resolves to the service definition", () => {
    expect(defOn("web:")).toEqual({ kind: "service", name: "web" });
    expect(defOn("db:")).toEqual({ kind: "service", name: "db" });
  });

  test("cursor on a network/volume key resolves to its definition", () => {
    expect(defOn("frontend:")).toEqual({ kind: "network", name: "frontend" });
    expect(defOn("pgdata:")).toEqual({ kind: "volume", name: "pgdata" });
  });

  test("cursors elsewhere resolve to nothing", () => {
    expect(defOn("image:")).toBeNull();
    expect(defOn("services:")).toBeNull();
    expect(defOn("networks:")).toBeNull();
    const doc = parse(TEXT);
    expect(definitionAtOffset(doc, -1)).toBeNull();
    expect(definitionAtOffset(doc, TEXT.length + 50)).toBeNull();
  });
});

describe("definitionOfName", () => {
  const TEXT = "services:\n  web: {}\n  db: {}\n";

  test("finds the defined key node", () => {
    const def = definitionOfName(parse(TEXT), "service", "db");
    expect(def).toMatchObject({ kind: "service", name: "db" });
    expect(def?.node).toBeDefined();
  });

  test("returns null for unknown names and sections", () => {
    expect(definitionOfName(parse(TEXT), "service", "cache")).toBeNull();
    expect(definitionOfName(parse(TEXT), "network", "web")).toBeNull();
  });
});

describe("refNameOffsets", () => {
  const TEXT = `services:
  web:
    depends_on:
      - db
      - "cache"
    volumes:
      - dbdata:/var/lib/mysql
  db: {}
volumes:
  dbdata: {}
`;

  /**
   * refNameOffsets with the null cases turned into hard failures, so the
   * destructuring below never needs a non-null assertion.
   */
  const offsetsOf = (
    text: string,
    ref: ComposeRef | null,
  ): [number, number] => {
    if (!ref) {
      throw new Error("expected a reference");
    }
    const offsets = refNameOffsets(text, ref);
    if (!offsets) {
      throw new Error("expected name offsets");
    }
    return offsets;
  };

  test("a plain block-sequence entry covers exactly the name", () => {
    const doc = parse(TEXT);
    const offset = TEXT.indexOf("- db") + 3;
    const ref = refAtOffset(doc, offset);
    expect(ref).toMatchObject({ name: "db" });
    // Trailing newline included in the node range must NOT be covered.
    expect(offsetsOf(TEXT, ref)).toEqual([
      TEXT.indexOf("- db") + 2,
      TEXT.indexOf("- db") + 4,
    ]);
  });

  test("a quoted entry covers the value, not the quotes", () => {
    const doc = parse(TEXT);
    const ref = refAtOffset(doc, TEXT.indexOf('"cache"') + 2);
    const [start, end] = offsetsOf(TEXT, ref);
    expect(TEXT.slice(start, end)).toBe("cache");
    expect(TEXT[start - 1]).toBe('"');
    expect(TEXT[end]).toBe('"');
  });

  test("a short-syntax volume mount covers only the name prefix", () => {
    const doc = parse(TEXT);
    const ref = refAtOffset(doc, TEXT.indexOf("dbdata:/var") + 1);
    const [start, end] = offsetsOf(TEXT, ref);
    expect(TEXT.slice(start, end)).toBe("dbdata");
    expect(TEXT[end]).toBe(":");
  });

  test("a volume definition key covers the whole name", () => {
    const doc = parse(TEXT);
    const [start, end] = offsetsOf(
      TEXT,
      definitionOfName(doc, "volume", "dbdata"),
    );
    expect(TEXT.slice(start, end)).toBe("dbdata");
  });

  test("mismatches return null", () => {
    const doc = parse(TEXT);
    const def = definitionOfName(doc, "volume", "dbdata");
    if (!def) {
      throw new Error("expected a definition");
    }
    // A mount-string check against a plain name that is not a prefix.
    expect(
      refNameOffsets(TEXT, { ...def, kind: "volume", name: "other" }),
    ).toBeNull();
    expect(
      refNameOffsets(TEXT, { ...def, kind: "service", name: "other" }),
    ).toBeNull();
  });

  test("nodes without a range return null", () => {
    const doc = parse(TEXT);
    const def = definitionOfName(doc, "volume", "dbdata");
    if (!def) {
      throw new Error("expected a definition");
    }
    const bare = { ...def, node: { ...def.node, range: undefined } };
    expect(refNameOffsets(TEXT, bare as unknown as typeof def)).toBeNull();
  });
});

describe("isValidRefName", () => {
  test("accepts compose-spec names", () => {
    expect(isValidRefName("web")).toBe(true);
    expect(isValidRefName("web-front_2.example")).toBe(true);
  });

  test("rejects names compose would misparse", () => {
    expect(isValidRefName("")).toBe(false);
    expect(isValidRefName("a b")).toBe(false);
    expect(isValidRefName("a:b")).toBe(false);
    expect(isValidRefName("${VAR}")).toBe(false);
    expect(isValidRefName("a\nb")).toBe(false);
  });
});

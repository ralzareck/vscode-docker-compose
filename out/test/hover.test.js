"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Tests for the hover logic in src/hover.ts (pure functions, no vscode stub
 * needed).
 *
 * Parses a sample compose file into a YAML AST, "hovers" at the offsets of
 * specific keys and values, and checks the resolved schema path and the
 * rendered Markdown (description, type, allowed values). Run with `npm test`.
 */
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const hover_1 = require("../hover");
const YAML = __importStar(require("yaml"));
const repo = path.join(__dirname, '..', '..');
// The real bundled schema is used, so $defs/$ref/oneOf resolution is tested.
const schema = JSON.parse(fs.readFileSync(path.join(repo, 'schemas/compose-spec.json'), 'utf8'));
const sample = `name: my-stack
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      target: dev
    depends_on:
      db:
        condition: service_healthy
    ports:
      - "8080:80"
    restart: always
x-custom: {}
networks:
  frontend:
    driver: bridge
`;
/** Offset of the nth (1-based) occurrence of `needle` in `text`. */
function offsetOf(text, needle, occurrence = 1) {
    let index = -1;
    for (let i = 0; i < occurrence; i++) {
        index = text.indexOf(needle, index + 1);
    }
    return index;
}
/** Simulate a hover just inside the token: return path segments + hover text. */
function hoverAt(text, needle, occurrence = 1) {
    const doc = YAML.parseDocument(text, { keepSourceTokens: true });
    const segments = (0, hover_1.pathAtOffset)(doc, offsetOf(text, needle, occurrence) + 1);
    const node = segments ? (0, hover_1.lookupSchemaPath)(schema, segments) : null;
    return { segments, text: (0, hover_1.buildHoverText)(node, segments || []) };
}
let failures = 0;
function check(label, cond, extra) {
    console.log((cond ? 'PASS' : 'FAIL'), label, extra || '');
    if (!cond)
        failures++;
}
// Top-level key resolves to the schema's root `services` property.
const top = hoverAt(sample, 'services:');
check('hover on services -> path', top.segments.join('.') === 'services', top.segments && top.segments.join('.'));
check('hover on services -> description', !!top.text && /services/i.test(top.text), top.text && top.text.slice(0, 80));
// Nested key resolves through the full document path.
const image = hoverAt(sample, 'image:');
check('hover on image -> path', image.segments.join('.') === 'services.web.image', image.segments && image.segments.join('.'));
check('hover on image -> description', !!image.text && image.text.length > 10, image.text && image.text.slice(0, 80));
// Deeper nesting (services.web.build.context).
const context = hoverAt(sample, 'context:');
check('hover on build.context -> path', context.segments.join('.') === 'services.web.build.context', context.segments && context.segments.join('.'));
check('hover on build.context -> description', !!context.text && context.text.length > 10);
// Enum value: path resolves to the condition property and the hover lists
// the allowed values (oneOf/const in the schema).
const condition = hoverAt(sample, 'service_healthy');
check('hover on enum value -> path includes condition', condition.segments.join('.') === 'services.web.depends_on.db.condition', condition.segments && condition.segments.join('.'));
check('hover on enum value -> shows allowed values', !!condition.text && /Allowed values/.test(condition.text) && condition.text.includes('service_healthy'));
// List items contribute a numeric segment to the path.
const seqItem = hoverAt(sample, '"8080:80"');
check('hover on ports list item -> path includes index', Array.isArray(seqItem.segments) && seqItem.segments.includes(0), seqItem.segments && seqItem.segments.join('.'));
check('hover on ports list item -> text', !!seqItem.text);
// x- extension keys resolve via the additionalProperties fallback.
const xKey = hoverAt(sample, 'x-custom');
check('hover on x- extension key -> resolves', !!xKey.text, xKey.text && xKey.text.slice(0, 60));
const driver = hoverAt(sample, 'bridge');
check('hover on driver value -> description or enum', !!driver.text);
const bogus = hoverAt(sample, 'name: my-stack');
check('hover on top-level scalar -> text', !!bogus.text);
// Offset 0 (before any content) still yields a usable (empty) path.
const outside = (() => {
    const doc = YAML.parseDocument(sample, { keepSourceTokens: true });
    return (0, hover_1.pathAtOffset)(doc, 0);
})();
check('path at doc start -> non-null', Array.isArray(outside));
if (failures > 0) {
    console.log(`FAILURES: ${failures}`);
    process.exit(1);
}
console.log('hover.test: ALL-PASS');
//# sourceMappingURL=hover.test.js.map
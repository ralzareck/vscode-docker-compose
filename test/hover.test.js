const path = require('path');
const fs = require('fs');
const { pathAtOffset, lookupSchemaPath, buildHoverText } = require('../hover');
const YAML = require('yaml');

const repo = path.join(__dirname, '..');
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

function offsetOf(text, needle, occurrence = 1) {
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, index + 1);
  }
  return index;
}

function hoverAt(text, needle, occurrence = 1) {
  const doc = YAML.parseDocument(text, { keepSourceTokens: true });
  const segments = pathAtOffset(doc, offsetOf(text, needle, occurrence) + 1);
  const node = segments ? lookupSchemaPath(schema, segments) : null;
  return { segments, text: buildHoverText(node, segments || []) };
}

let failures = 0;
function check(label, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL'), label, extra || '');
  if (!cond) failures++;
}

const top = hoverAt(sample, 'services:');
check('hover on services -> path', top.segments.join('.') === 'services', top.segments && top.segments.join('.'));
check('hover on services -> description', !!top.text && /services/i.test(top.text), top.text && top.text.slice(0, 80));

const image = hoverAt(sample, 'image:');
check('hover on image -> path', image.segments.join('.') === 'services.web.image', image.segments && image.segments.join('.'));
check('hover on image -> description', !!image.text && image.text.length > 10, image.text && image.text.slice(0, 80));

const context = hoverAt(sample, 'context:');
check('hover on build.context -> path', context.segments.join('.') === 'services.web.build.context', context.segments && context.segments.join('.'));
check('hover on build.context -> description', !!context.text && context.text.length > 10);

const condition = hoverAt(sample, 'service_healthy');
check('hover on enum value -> path includes condition', condition.segments.join('.') === 'services.web.depends_on.db.condition', condition.segments && condition.segments.join('.'));
check('hover on enum value -> shows allowed values', !!condition.text && /Allowed values/.test(condition.text) && condition.text.includes('service_healthy'));

const seqItem = hoverAt(sample, '"8080:80"');
check('hover on ports list item -> path includes index', Array.isArray(seqItem.segments) && seqItem.segments.includes(0), seqItem.segments && seqItem.segments.join('.'));
check('hover on ports list item -> text', !!seqItem.text);

const xKey = hoverAt(sample, 'x-custom');
check('hover on x- extension key -> resolves', !!xKey.text, xKey.text && xKey.text.slice(0, 60));

const driver = hoverAt(sample, 'bridge');
check('hover on driver value -> description or enum', !!driver.text);

const bogus = hoverAt(sample, 'name: my-stack');
check('hover on top-level scalar -> text', !!bogus.text);

const outside = (() => {
  const doc = YAML.parseDocument(sample, { keepSourceTokens: true });
  return pathAtOffset(doc, 0);
})();
check('path at doc start -> non-null', Array.isArray(outside));

if (failures > 0) {
  console.log(`FAILURES: ${failures}`);
  process.exit(1);
}
console.log('hover.test: ALL-PASS');

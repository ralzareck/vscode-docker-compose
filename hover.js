const { YAMLMap, YAMLSeq } = require('yaml');

const MAX_DESCRIPTION_LENGTH = 800;
const MAX_SCHEMA_DEPTH = 25;

function inRange(node, offset) {
  return Array.isArray(node.range) && offset >= node.range[0] && offset <= node.range[node.range.length - 1];
}

function keyValue(key) {
  if (!key) {
    return null;
  }
  return key.value !== null && key.value !== undefined ? String(key.value) : key.source;
}

function pathAtOffset(yamlDoc, offset) {
  const path = [];
  let node = yamlDoc.contents;
  if (!node || !inRange(node, offset)) {
    return null;
  }
  let guard = 0;
  while (node && guard++ < 200) {
    if (node instanceof YAMLMap) {
      let descended = false;
      for (const pair of node.items) {
        if (pair.key && inRange(pair.key, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          return path;
        }
        if (pair.value && inRange(pair.value, offset)) {
          const key = keyValue(pair.key);
          if (key !== null) {
            path.push(key);
          }
          node = pair.value;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else if (node instanceof YAMLSeq) {
      let descended = false;
      for (let i = 0; i < node.items.length; i++) {
        const item = node.items[i];
        if (item && inRange(item, offset)) {
          path.push(i);
          node = item;
          descended = true;
          break;
        }
      }
      if (!descended) {
        return path;
      }
    } else {
      return path;
    }
  }
  return path;
}

function resolveRef(node, root, depth = 0) {
  while (node && typeof node.$ref === 'string' && node.$ref.startsWith('#/') && depth < MAX_SCHEMA_DEPTH) {
    let target = root;
    for (const raw of node.$ref.slice(2).split('/')) {
      const segment = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      target = target ? target[segment] : undefined;
    }
    node = target;
    depth++;
  }
  return node || null;
}

function branchesOf(node, root, depth = 0) {
  const out = [];
  const walk = (current, d) => {
    const resolved = resolveRef(current, root);
    if (!resolved || d > MAX_SCHEMA_DEPTH || out.includes(resolved)) {
      return;
    }
    out.push(resolved);
    for (const key of ['allOf', 'oneOf', 'anyOf']) {
      if (Array.isArray(resolved[key])) {
        for (const branch of resolved[key]) {
          walk(branch, d + 1);
        }
      }
    }
  };
  walk(node, depth);
  return out;
}

function lookupSchemaPath(schema, segments) {
  let node = schema;
  for (const segment of segments) {
    if (typeof segment === 'number') {
      const resolved = resolveRef(node, schema);
      if (!resolved || !resolved.items) {
        return null;
      }
      node = resolved.items;
      continue;
    }
    let next = null;
    const branches = branchesOf(node, schema);
    for (const branch of branches) {
      if (branch.properties && Object.prototype.hasOwnProperty.call(branch.properties, segment)) {
        next = branch.properties[segment];
        break;
      }
      if (branch.patternProperties) {
        for (const [pattern, subSchema] of Object.entries(branch.patternProperties)) {
          try {
            if (new RegExp(pattern).test(segment)) {
              next = subSchema;
              break;
            }
          } catch (error) {
            /* invalid pattern in schema - ignore */
          }
        }
        if (next) {
          break;
        }
      }
    }
    if (!next) {
      for (const branch of branches) {
        if (branch.additionalProperties && typeof branch.additionalProperties === 'object') {
          next = branch.additionalProperties;
          break;
        }
      }
    }
    if (!next) {
      return null;
    }
    node = next;
  }
  return resolveRef(node, schema);
}

function truncate(text, max = MAX_DESCRIPTION_LENGTH) {
  const clean = String(text).trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}

function buildHoverText(schemaNode, segments) {
  if (!schemaNode) {
    return null;
  }
  const lines = [];
  const displayPath = segments.filter(s => typeof s === 'string').join('.');
  if (displayPath) {
    lines.push(`**\`${displayPath}\`**`);
  }
  if (schemaNode.description) {
    lines.push(truncate(schemaNode.description));
  }
  if (schemaNode.type) {
    const type = Array.isArray(schemaNode.type) ? schemaNode.type.join(' | ') : schemaNode.type;
    lines.push(`*Type*: \`${type}\``);
  }
  if (Array.isArray(schemaNode.enum) && schemaNode.enum.length > 0) {
    lines.push(`*Allowed values*: ${schemaNode.enum.map(v => '`' + v + '`').join(', ')}`);
  } else if (schemaNode.oneOf || schemaNode.anyOf) {
    const options = [];
    for (const branch of schemaNode.oneOf || schemaNode.anyOf || []) {
      if (branch && branch.const !== undefined) {
        options.push(branch.const);
      } else if (branch && branch.enum && branch.enum.length === 1) {
        options.push(branch.enum[0]);
      }
    }
    if (options.length > 0) {
      lines.push(`*Allowed values*: ${options.map(v => '`' + v + '`').join(', ')}`);
    }
  }
  return lines.length > 0 ? lines.join('\n\n') : null;
}

module.exports = { pathAtOffset, resolveRef, branchesOf, lookupSchemaPath, buildHoverText };

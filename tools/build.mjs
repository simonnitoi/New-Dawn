/**
 * New Dawn — Zero-Dependency Single-File Bundler
 * Compiles modular ES source files + CSS + gzipped GIS data into standalone NewDawn.html.
 * Usage: node tools/build.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DATA = path.join(ROOT, 'data');

/**
 * Lightweight ES Module -> isolated module-registry IIFE bundler.
 * Supports static named/namespace/default imports & exports across arbitrary module graphs.
 */
function bundleEntry(entryAbsPath) {
  const modules = new Map(); // id -> transformed body

  function toId(absPath) {
    return path.relative(ROOT, absPath).replace(/\\/g, '/');
  }

  function resolveDep(fromAbs, spec) {
    const base = path.resolve(path.dirname(fromAbs), spec);
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    if (fs.existsSync(base + '.js')) return base + '.js';
    throw new Error(`Cannot resolve import "${spec}" from ${toId(fromAbs)}`);
  }

  function processFile(absPath) {
    const id = toId(absPath);
    if (modules.has(id)) return id;
    modules.set(id, null); // placeholder for cycle guard

    let code = fs.readFileSync(absPath, 'utf8');
    const exportedBindings = []; // [exportName, localName]

    // 1. Named imports (single or multi-line): import { a, b as c } from './x.js';
    code = code.replace(
      /import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/g,
      (_, specList, spec) => {
        const depId = processFile(resolveDep(absPath, spec));
        const mapped = specList
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((item) => {
            const m = item.match(/^(\w+)\s+as\s+(\w+)$/);
            return m ? `${m[1]}: ${m[2]}` : item;
          })
          .join(', ');
        return `const { ${mapped} } = __req(${JSON.stringify(depId)});`;
      }
    );

    // 2. Namespace imports: import * as foo from './x.js';
    code = code.replace(
      /import\s*\*\s*as\s+(\w+)\s+from\s*['"]([^'"]+)['"]\s*;?/g,
      (_, localName, spec) => {
        const depId = processFile(resolveDep(absPath, spec));
        return `const ${localName} = __req(${JSON.stringify(depId)});`;
      }
    );

    // 3. Side-effect imports: import './x.js';
    code = code.replace(
      /import\s*['"]([^'"]+)['"]\s*;?/g,
      (_, spec) => {
        const depId = processFile(resolveDep(absPath, spec));
        return `__req(${JSON.stringify(depId)});`;
      }
    );

    // 4. Export declarations: export const/let/var/function/async function/class NAME
    code = code.replace(
      /\bexport\s+(async\s+function|function|class|const|let|var)\s+(\w+)/g,
      (_, decl, name) => {
        exportedBindings.push([name, name]);
        return `${decl} ${name}`;
      }
    );

    // 5. Export blocks: export { a, b as c };
    code = code.replace(
      /\bexport\s*\{([\s\S]*?)\}\s*;?/g,
      (_, list) => {
        for (const raw of list.split(',')) {
          const item = raw.trim();
          if (!item) continue;
          const m = item.match(/^(\w+)\s+as\s+(\w+)$/);
          if (m) exportedBindings.push([m[2], m[1]]);
          else exportedBindings.push([item, item]);
        }
        return '';
      }
    );

    const exportFooter = exportedBindings
      .map(([expName, localName]) => `exports.${expName} = ${localName};`)
      .join('\n');

    modules.set(id, `${code}\n${exportFooter}`);
    return id;
  }

  const entryId = processFile(entryAbsPath);
  const entries = [];
  for (const [id, body] of modules.entries()) {
    entries.push(`${JSON.stringify(id)}: function(exports, __req) {\n${body}\n}`);
  }

  return `(function() {
  "use strict";
  const __mods = {\n${entries.join(',\n')}\n  };
  const __cache = Object.create(null);
  function __req(id) {
    if (__cache[id]) return __cache[id];
    const exp = {};
    __cache[id] = exp;
    __mods[id](exp, __req);
    return exp;
  }
  __req(${JSON.stringify(entryId)});
})();`;
}

function readB64(filePath) {
  return fs.readFileSync(filePath).toString('base64');
}

function main() {
  const t0 = Date.now();
  const shellHtml = fs.readFileSync(path.join(SRC, 'ui', 'shell.html'), 'utf8');
  const css = fs.readFileSync(path.join(SRC, 'ui', 'styles.css'), 'utf8');
  const mainBundle = bundleEntry(path.join(SRC, 'main.js'));

  const hexBinPath = path.join(DATA, 'world_hexes.bin.gz');
  const metaPath = path.join(DATA, 'world_meta.json.gz');
  const placesPath = path.join(DATA, 'world_places.json.gz');
  if (!fs.existsSync(hexBinPath)) {
    throw new Error('Missing data/world_hexes.bin.gz — run data_pipeline/bake_world_map.py first.');
  }
  if (!fs.existsSync(metaPath)) {
    throw new Error('Missing data/world_meta.json.gz — run data_pipeline/bake_political.py first.');
  }

  const embeddedData = {
    worldHexesB64: readB64(hexBinPath),
    worldMetaB64: readB64(metaPath),
    worldPlacesB64: fs.existsSync(placesPath) ? readB64(placesPath) : null,
  };
  const dataScript = `window.__NEW_DAWN_DATA__ = ${JSON.stringify(embeddedData)};`;

  // Escape </script> defensively inside inline scripts
  const safeDataScript = dataScript.replace(/<\/script>/gi, '<\\/script>');
  const safeMainBundle = mainBundle.replace(/<\/script>/gi, '<\\/script>');

  const outHtml = shellHtml
    .replace('/*__INLINE_CSS__*/', () => css)
    .replace('/*__EMBEDDED_DATA__*/', () => safeDataScript)
    .replace('/*__MAIN_BUNDLE__*/', () => safeMainBundle);

  const outPath = path.join(ROOT, 'NewDawn.html');
  fs.writeFileSync(outPath, outHtml, 'utf8');

  const sizeKb = (Buffer.byteLength(outHtml, 'utf8') / 1024).toFixed(1);
  console.log(`[build] Generated NewDawn.html (${sizeKb} KB) in ${Date.now() - t0} ms`);
}

main();

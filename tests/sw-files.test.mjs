// The Hot Map's service worker keeps the page's own files for a phone with no
// signal (site/map/sw.js FILES). Every module the page loads at start, and
// every module those import, must be in that list, or the page opened with
// no signal breaks (Stage 3 review, 20 Dec 2026: three new modules were
// missing).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site', 'map');
const read = f => fs.readFileSync(path.join(MAP, f), 'utf8');

function files() {
  const m = read('sw.js').match(/const FILES = (\[[^\]]*\])/);
  assert.ok(m, 'sw.js has a FILES list');
  return new Set(JSON.parse(m[1].replace(/'/g, '"')).map(f => path.posix.normalize(f)));
}

// The static imports of a module, as paths relative to site/map.
function imports(rel) {
  const src = fs.readFileSync(path.join(MAP, rel), 'utf8');
  const out = [];
  for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) out.push(m[1]);
  for (const m of src.matchAll(/^\s*import\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) out.push(m[1]);
  // Resolved, then written relative to site/map again (../map/x.js is x.js).
  return out.map(s => path.posix.relative('/m/map', path.posix.resolve('/m/map', path.posix.dirname(rel), s)));
}

test('every module the map page loads at start is kept for no signal', () => {
  const keep = files();
  const html = read('index.html');
  const start = [...html.matchAll(/<script[^>]*src="([^"]+)"/g), ...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)]
    .map(m => m[1]).filter(s => !/^[a-z]+:|^\/\//.test(s)).map(s => path.posix.normalize(s.replace(/[?#].*$/, '')));
  assert.ok(start.includes('map.js'), 'index.html loads map.js');
  const seen = new Set(), todo = [...start];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue; seen.add(f);
    if (f.endsWith('.js') && fs.existsSync(path.join(MAP, f))) todo.push(...imports(f));
  }
  const missing = [...seen].filter(f => !keep.has(f));
  assert.deepEqual(missing, [], `sw.js FILES is missing: ${missing.join(', ')}`);
});

// The page asks for its code at once (index.html, modulepreload), not one
// file after another as each names the next. A module new to map.js's
// imports, or to theirs, is asked for there too (Stage 4 review, 20 Dec
// 2026: fctrails.js was missing, a round trip more on a first visit).
test('every module map.js imports, and every one they import, is asked for at once', () => {
  const html = read('index.html');
  const pre = new Set([...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)].map(m => path.posix.normalize(m[1])));
  const seen = new Set(), todo = ['map.js'];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue; seen.add(f);
    if (f.endsWith('.js') && fs.existsSync(path.join(MAP, f))) todo.push(...imports(f));
  }
  assert.ok(seen.size > 10 && seen.has('fcgl.js') && seen.has('../app.js'), `the walk found map.js's imports (${[...seen].join(', ')})`);
  const missing = [...seen].filter(f => !pre.has(f));
  assert.deepEqual(missing, [], `index.html has no modulepreload for: ${missing.join(', ')}`);
});

test('a new list of kept files comes with a new version', () => {
  // The version names the cache, so a phone that kept an older list fetches
  // it again. v55 went live without Stage 3's five modules (the UI polish),
  // so the list with them is at least v56.
  const v = Number(read('sw.js').match(/nvr-hot-shell-v(\d+)/)?.[1]);
  assert.ok(v >= 56, `shell version ${v}`);
});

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
import vm from 'node:vm';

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
  // so the list with them is at least v56; the seafloor's wiring (map.js,
  // quality.js, about.html) is v61.
  const v = Number(read('sw.js').match(/nvr-hot-shell-v(\d+)/)?.[1]);
  assert.ok(v >= 61, `shell version ${v}`);
});

// The seafloor (High only) is loaded by dynamic import once the first view is
// in and the tier is settled, so the first load and the Standard tier never
// ask for its code: it is not imported, preloaded or kept up front. With no
// signal the page still opens (the depth colours under it are the map).
test('the seafloor\'s code is loaded only by dynamic import: never imported up front, preloaded or kept at install', () => {
  const js = read('map.js'), html = read('index.html');
  assert.doesNotMatch(js, /^\s*(import|export)\s[^;]*['"]\.\/seafloor\.js['"]/m, 'no static import of seafloor.js');
  assert.match(js, /highOnly\('seafloor', \(\) => import\('\.\/seafloor\.js'\)/);
  assert.doesNotMatch(html, /seafloor/, 'index.html neither loads nor preloads it');
  assert.ok(![...files()].some(f => /seafloor/.test(f)), 'not in sw.js FILES: kept when first fetched, under this version\'s cache');
});

// sw.js run with a stand-in for the browser's worker: which requests it
// answers, and from where.
function worker() {
  const on = {}, opened = [], net = [];
  const store = new Map(); // cache name -> Map(key -> Response)
  const cache = name => {
    if (!store.has(name)) store.set(name, new Map());
    const c = store.get(name), key = r => (typeof r === 'string' ? r : r.url);
    return { match: async r => c.get(key(r))?.clone(), put: async (r, res) => { c.set(key(r), res); }, addAll: async () => {}, keys: async () => [], delete: async () => true };
  };
  let online = true;
  const sandbox = {
    self: { addEventListener: (t, f) => { on[t] = f; }, skipWaiting: () => {}, clients: { claim: () => {} } },
    location: { origin: 'https://nvr.test' },
    caches: { open: async name => { opened.push(name); return cache(name); }, match: async () => undefined, keys: async () => [], delete: async () => true },
    fetch: async r => { net.push([r.url, r.cache]); if (!online) throw new TypeError('offline'); return new Response('{}', { status: 200 }); },
    Request, Response, URL,
  };
  vm.runInNewContext(read('sw.js'), sandbox);
  async function ask(p, init) {
    const e = { request: new Request(`https://nvr.test${p}`, init), answer: null, respondWith(x) { this.answer = x; } };
    on.fetch(e);
    return e.answer && (await e.answer);
  }
  return { ask, opened, net, offline: () => { online = false; } };
}

test('the service worker sends the seafloor\'s archives straight to the server and takes its list from the network first', async () => {
  const w = worker();
  // Range requests for the archives: not answered by the worker at all.
  assert.equal(await w.ask('/map/seafloor/top-576f76cd.pmtiles', { headers: { range: 'bytes=0-16383' } }), null);
  assert.equal(await w.ask('/map/seafloor/b1-c37a0ad0.pmtiles'), null);
  assert.deepEqual(w.net, []);
  // The list, as seafloor.js asks for it (cache: 'no-cache'): from the
  // network, revalidated, never from the shell cache, so a rebuild's new
  // file names are seen at once.
  const res = await w.ask('/map/seafloor/seafloor.json', { cache: 'no-cache' });
  assert.equal(res.status, 200);
  assert.deepEqual(w.net, [['https://nvr.test/map/seafloor/seafloor.json', 'no-cache']]);
  assert.ok(!w.opened.some(n => n.startsWith('nvr-hot-shell')), `the list never comes from the shell cache (${w.opened.join(', ')})`);
  // With no signal, the copy kept from the last visit, marked as kept.
  w.offline();
  await new Promise(r => setTimeout(r, 0));
  const kept = await w.ask('/map/seafloor/seafloor.json', { cache: 'no-cache' });
  assert.ok(kept.headers.get('x-nvr-cached'), 'marked as a kept copy');
});

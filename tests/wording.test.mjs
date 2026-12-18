// The offer's name on the public site is "The First 1,000", written exactly
// so (Corey, 18 Dec 2026). The old name must not come back anywhere under
// site/: every text file is read, the binary ones (map tiles, pictures,
// fonts, glyphs) and the bundled map library are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const BINARY = /\.(pmtiles|png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pbf)$/i;

function textFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') out.push(...textFiles(p)); }
    else if (!BINARY.test(e.name)) out.push(p);
  }
  return out;
}

test('the old offer name appears nowhere in site/', () => {
  const files = textFiles(SITE);
  assert.ok(files.some(f => f.endsWith(path.join('map', 'map.js'))), 'the map page is among the files read');
  const hits = files.filter(f => /founding/i.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f));
  assert.deepEqual(hits, []);
});

test('the new name is written exactly "The First 1,000" where the page names the offer', () => {
  const html = fs.readFileSync(path.join(SITE, 'map', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(SITE, 'map', 'map.js'), 'utf8');
  assert.match(html, /Join The First 1,000/);
  assert.match(js, /Join The First 1,000/);
  // Never "the First 1,000", "The first 1,000 spots" or "First 1000" as the name.
  for (const [name, src] of [['index.html', html], ['map.js', js]]) {
    assert.doesNotMatch(src, /\bthe First 1,000|First 1000\b/, `${name}: the name is capitalised exactly`);
  }
  assert.doesNotMatch(js, /15% off your first order/, 'the terms are 15% off the first drop');
});

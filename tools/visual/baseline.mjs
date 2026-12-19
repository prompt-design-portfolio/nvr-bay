// Takes the visual tests' baselines (tests/visual/) from this working tree's
// code: where every piece of the interface is, in five views and four
// layer states on a phone, and the map's style for each background. Run it
// only on code whose look is the reference (before a change, never to make
// a failing test pass). It measures three times, each in a new browser, and
// writes nothing unless the three agree exactly.
//
//   node tools/visual/baseline.mjs [--runs 3] [--force] [--root DIR] [--only boxes|styles]
//
// --force: write even when site/ has changes that are not committed.
// --root: the code to measure, another working tree (e.g. a git worktree of
//   the reference commit); the baselines are still written here.
// --only: take one of the two baselines and leave the other as it is.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { REPO, AT, PHONE, VIEWS, STATES, BASES, EXCLUDED, serveFixtures, collectBoxes, collectStyles } from './page.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = +arg('runs', 3), DPR = 3;
const OUT = path.join(REPO, 'tests', 'visual');

const ROOT = path.resolve(arg('root', REPO)), ONLY = arg('only', null);
if (ONLY && !['boxes', 'styles'].includes(ONLY)) { console.error('--only boxes or --only styles'); process.exit(2); }
const git = (...a) => execFileSync('git', a, { cwd: ROOT }).toString().trim();
const dirty = git('status', '--porcelain', '--', 'site');
if (dirty && !process.argv.includes('--force')) { console.error(`site/ has changes that are not committed; the baselines must come from committed code:\n${dirty}`); process.exit(1); }

const srv = await serveFixtures(ROOT);
const runs = [];
let version = null;
for (let i = 0; i < RUNS; i++) {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  version = browser.version();
  const t0 = Date.now();
  const b = ONLY === 'styles' ? { boxes: {}, errors: [] } : await collectBoxes(browser, srv.url, { dpr: DPR });
  const s = ONLY === 'boxes' ? { styles: {}, errors: [] } : await collectStyles(browser, srv.url, { dpr: DPR });
  await browser.close();
  const errors = [...b.errors, ...s.errors];
  if (errors.length) { console.error(`Run ${i + 1}: the page reported errors:\n${errors.join('\n')}`); process.exit(1); }
  runs.push({ boxes: JSON.stringify(b.boxes), styles: JSON.stringify(s.styles) });
  const sha = x => crypto.createHash('sha256').update(x).digest('hex').slice(0, 16);
  console.log(`Run ${i + 1}: ${Math.round((Date.now() - t0) / 1000)} s, boxes ${sha(runs[i].boxes)}, styles ${sha(runs[i].styles)}`);
}
await srv.close();
if (runs.some(r => r.boxes !== runs[0].boxes || r.styles !== runs[0].styles)) { console.error('The runs differ: nothing written. Find what moves between runs first.'); process.exit(1); }

const made = { code: git('rev-parse', '--short', 'HEAD'), data: 'tests/fixtures/visual-2026-12-19 (update 2026-12-19T12:30)', forecast: 'tests/fixtures/forecast-2026-12-19', clock: AT, viewport: `${PHONE.width} x ${PHONE.height}`, dpr: DPR, imagery: 'stub (tools/visual/tiles.mjs)', chromium: version, runs: RUNS };
// One line per box: a list of plain numbers is written on one line.
const write = (f, o) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(o, null, 1).replace(/\[\s+(-?[\d.e+-]+(?:,\s+-?[\d.e+-]+)*)\s+\]/g, (_, a) => `[${a.split(/,\s+/).join(', ')}]`) + '\n');
fs.mkdirSync(OUT, { recursive: true });
if (ONLY !== 'styles') write('ui-boxes.json', {
  about: 'Where every visible piece of the interface is ([x, y, width, height] in CSS px) on a phone, in each view and layer state, from the code named in made. Taken by tools/visual/baseline.mjs; read by tests/visual.browser.mjs.',
  made, views: VIEWS, states: STATES, excluded: EXCLUDED.map(([selector, reason]) => ({ selector, reason })), boxes: JSON.parse(runs[0].boxes),
});
if (ONLY !== 'boxes') write('style-standard.json', {
  about: 'The map\'s style as MapLibre reports it (getStyle, normalised by tools/visual/page.mjs mapStyle) at the whole-Bay view with ?quality=standard, for each background. The Standard tier must draw exactly this.',
  made, backgrounds: BASES, styles: JSON.parse(runs[0].styles),
});
console.log(`Wrote ${ONLY === 'styles' ? 'style-standard.json' : ONLY === 'boxes' ? 'ui-boxes.json' : 'ui-boxes.json and style-standard.json'} in ${path.relative(REPO, OUT)}/ from ${made.code} (${RUNS} identical runs).`);

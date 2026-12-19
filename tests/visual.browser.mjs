// The Hot Map's look against its baselines, in a real browser (Chromium
// through Playwright). Run: npm run test:visual. Not part of `npm test`,
// which the checks (checks.yml) run without a browser; run this before and
// after any change to how the map is drawn.
//
// The visual-quality work on the map may change the map's own picture,
// never the interface over it (the owners' rule for that work): nothing
// may move or change size.
// And the Standard tier (?quality=standard) draws exactly today's map, so a
// phone that cannot take more sees no change at all.
//
// The baselines in tests/visual/ were taken from the code before that work
// (tools/visual/baseline.mjs, three identical runs). The page is opened as
// there: the repository's data from update 2026-12-19T12:30 kept frozen
// (tests/fixtures/visual-2026-12-19), the saved forecast with the clock at
// 9:40 pm Fri 18 Dec (tests/fixtures/forecast-2026-12-19), white perch, no
// spots count, a stand-in for USGS's pictures (tools/visual/tiles.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { VIEWS, STATES, BASES, serveFixtures, collectBoxes, collectStyles } from '../tools/visual/page.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// New interface elements allowed (exact keys, or patterns, as uiBoxes
// writes them). None: the owners put the source credits on the About page
// only (19 Dec 2026), so nothing new appears on the map.
const ALLOW_NEW = [];

const read = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'visual', f), 'utf8'));
const BOXES = read('ui-boxes.json'), STYLE = read('style-standard.json');
// The boxes are in CSS px and were the same at 1x and 3x on 19 Dec 2026
// (every box in all twenty views and states), so the check runs at 1x,
// about three times faster here (40 s against 2 min 17 s with this
// machine's software graphics); VISUAL_DPR=3 runs it at the phone's own.
const DPR = +(process.env.VISUAL_DPR || 1);

const server = await serveFixtures(ROOT);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
after(async () => { await browser.close(); await server.close(); });

const fmt = b => `[${b.join(', ')}]`;
const allowed = key => ALLOW_NEW.some(a => (a instanceof RegExp ? a.test(key) : a === key));

// The boxes are repeatable to the hundredth of a pixel here (every box, run
// after run), so nothing may move at all; VISUAL_TOLERANCE (CSS px) is for a
// machine whose text measures differently.
const TOL = +(process.env.VISUAL_TOLERANCE || 0.01);

// On both tiers: Standard at 1x (as above), and High at 2x, where the sharper
// satellite picture is drawn (a 1x screen does not get it).
for (const [tier, dpr] of [['standard', DPR], ['high', +(process.env.VISUAL_DPR || 2)]]) {
  test(`no interface element moved or changed size (${tier})`, async t => {
    const { boxes, errors } = await collectBoxes(browser, server.url, { dpr, query: `quality=${tier}` });
    assert.deepEqual(errors, [], 'the page reported no errors');
    for (const v of VIEWS) for (const s of STATES) await t.test(`${v.name}, ${s.name}`, () => {
      const k = `${v.id}/${s.id}`, was = BOXES.boxes[k], now = boxes[k], bad = [];
      for (const [el, b] of Object.entries(was)) {
        if (!now[el]) bad.push(`${el}: gone (was ${fmt(b)})`);
        else if (now[el].some((x, i) => Math.abs(x - b[i]) > TOL)) bad.push(`${el}: ${fmt(b)} now ${fmt(now[el])}`);
      }
      for (const el of Object.keys(now)) if (!(el in was) && !allowed(el)) bad.push(`${el}: new at ${fmt(now[el])}`);
      assert.ok(!bad.length, `${tier}: ${bad.length} interface element(s) differ from tests/visual/ui-boxes.json ([x, y, width, height]):\n${bad.join('\n')}`);
    });
  });
}

// What differs between two styles, one line per value: layers by id
// (layers.shore4.paint.line-opacity: 0.35 now 0.36).
const byId = layers => Object.fromEntries(layers.map(l => [l.id, l]));
function changes(a, b, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const obj = x => x && typeof x === 'object' && !Array.isArray(x);
  if (!obj(a) || !obj(b)) return [`${at}: ${JSON.stringify(a) ?? 'none'} now ${JSON.stringify(b) ?? 'none'}`];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changes(a[k], b[k], at ? `${at}.${k}` : k));
}

// Today ?quality is not read by the page at all, so this passes on today's
// code; it must still pass once the tiers exist.
test('the Standard tier draws exactly today\'s map', async t => {
  const { styles, errors } = await collectStyles(browser, server.url, { dpr: DPR, query: 'quality=standard' });
  assert.deepEqual(errors, [], 'the page reported no errors');
  for (const b of BASES) await t.test(b.name, () => {
    const was = STYLE.styles[b.id], now = styles[b.id], ids = s => s.layers.map(l => l.id);
    const bad = changes({ ...was, layers: byId(was.layers) }, { ...now, layers: byId(now.layers) });
    if (!bad.length && ids(now).join() !== ids(was).join()) bad.push(`layer order: ${ids(was).join(' ')} now ${ids(now).join(' ')}`);
    assert.ok(!bad.length, `${b.name}: the style differs from tests/visual/style-standard.json:\n${bad.slice(0, 40).join('\n')}${bad.length > 40 ? `\n… and ${bad.length - 40} more` : ''}`);
  });
});

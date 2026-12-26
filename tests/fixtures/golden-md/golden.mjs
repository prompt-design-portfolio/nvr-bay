// Maryland's output, pinned (owners' Stage 1 rule: "the Maryland map keeps
// working exactly as it does today"). Rebuilds seven archived updates from
// their raw answers exactly as src/run.mjs does (the report, the day's
// caption and card, the Hot Map's ratings and the page's map files) and
// hashes each part. tests/golden-md.test.mjs compares the hashes with
// expected.json, made by make.mjs on the code as it was before Virginia.
//
// The approved changes are checked on their own in the test. D8: the Tidal
// Potomac's striped bass line and link name PRFC instead of Maryland DNR;
// those two values are taken out of every part (replaced by a marker, so
// where they appear stays pinned) and checked against EXPECTED_D8. D8b: the
// VMRC keys are taken out (takeD8b). The caption's warning headlines printed
// once (26 Dec 2026): the caption is hashed as rebuilt from before the change
// (captionBefore) and the change is checked against EXPECTED_ONCE.
//
// D8b (17 Dec 2026), approved with D8: Maryland places in Virginia water
// follow VMRC for the striped bass season (config/groups/md.json
// "place_agency"). It adds to the striped bass ratings a gate entry per
// "<part>@vmrc" and an `sa` on each such place, and the same keys to the
// page's index. Those are taken out here and checked on their own against
// EXPECTED_D8B; every hash stays as before, so the places' scores (no
// striped bass heat, as before) and everyone else's are unchanged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from '../../../src/report.mjs';
import { caption } from '../../../src/caption.mjs';
import { cardSvg } from '../../../src/card.mjs';
import { loadRules, buildRatings } from '../../../src/hotmap.mjs';
import { slotFor, readGz } from '../../../src/runs.mjs';
import { previousReport, previousRatings, writeMapData, agenciesOf, placeAgenciesOf } from '../../../src/run.mjs';
import { loadGroup } from '../../../src/groups.mjs';
import { isCancel } from '../../../site/when.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..', '..');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

// The archived updates (report.json + raw.json.gz), oldest first.
export const RUNS = ['2026/12/14', '2026/12/15', '2026/12/15/runs/1945', '2026/12/16', '2026/12/16/runs/1230', '2026/12/16/runs/1945', '2026/12/17'];

// The 14 Dec report was kept before reports held their calendar; run.mjs
// then takes season/striped-bass.json as it is now. That file changes
// every morning, so make.mjs keeps the copy it used here.
export const FALLBACK_CALENDAR = path.join(HERE, 'calendar-fallback.json');

// Files the map loads as they are.
export const STATIC = ['site/map/places.json', 'site/map/marine-zones.json', 'site/map/labels.json', 'site/map/bay.pmtiles', 'site/map/water.png', 'site/map/water-fill.png'];

// The page's own code and words: these will change in later stages, so a
// difference is reported, not a failure.
export function pageFiles() {
  const pick = (dir, ok) => fs.readdirSync(path.join(ROOT, dir)).filter(f => ok.test(f) && fs.statSync(path.join(ROOT, dir, f)).isFile()).sort().map(f => `${dir}/${f}`);
  return [...pick('site', /\.(js|css|html)$/), ...pick('site/map', /\.(js|css|html)$/)];
}

const MARK = '\u27e8D8\u27e9';

// JSON with every object's keys sorted.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// Takes the potomac striped bass line and link out of a season entry.
function takeD8(entry, where, d8) {
  if (!entry || typeof entry !== 'object' || !entry.link) return;
  d8.push({ where, line: entry.line, link: entry.link });
  entry.line = MARK;
  entry.link = MARK;
}

// Takes the D8b keys ("<part>@<agency>") out of a map of parts of the Bay.
function takeD8b(regions, where, d8b) {
  if (!regions || typeof regions !== 'object') return;
  for (const k of Object.keys(regions)) if (k.includes('@')) {
    const v = regions[k];
    d8b.entries.push({ where, key: k, ...(typeof v === 'object' ? { status: v.status, line: v.line, link: v.link } : { status: v }) });
    delete regions[k];
  }
}

// The caption's approved change (Corey, 26 Dec 2026): each warning headline
// is printed once. The caption as it was before, one line per alert that is
// not a cancellation, is rebuilt from the new one, so the hashes stay those
// in expected.json, and the test checks the change on its own. (make.mjs,
// if it is ever run again, would therefore still pin this rebuilt caption.)
function captionBefore(report, cap) {
  if (!report.alerts) return cap;
  const lines = cap.split('\n');
  let n = 1;
  while (n < lines.length && lines[n].startsWith('\u26a0\ufe0f ')) n++;
  return [lines[0], ...report.alerts.filter(a => !isCancel(a)).map(a => `\u26a0\ufe0f ${a.headline}`), ...lines.slice(n)].join('\n');
}
// A caption with each repeated warning line left out after its first.
export function warningsOnce(text) {
  const seen = new Set();
  return text.split('\n').filter(l => !l.startsWith('\u26a0\ufe0f ') || (!seen.has(l) && seen.add(l))).join('\n');
}

// One archived update rebuilt. Returns { id, parts: { name: hash }, d8: [...], d8b: { entries, places }, once }.
export function rebuildOne(rel) {
  const dir = path.join(ROOT, 'archive', rel);
  const kept = readJson(path.join(dir, 'report.json'));
  const raw = readGz(path.join(dir, 'raw.json.gz'));
  const now = new Date(kept.generated_at);
  const run = kept.run || slotFor(now);
  const calendar = kept.season?.calendar || readJson(FALLBACK_CALENDAR);
  const { config } = loadGroup(ROOT, 'md');
  const d8 = [], d8b = { entries: [], places: [] };
  let once = null;
  const parts = {};

  // The report, as runDay builds it.
  const report = build({ raw, config, calendar, now, previous: previousReport(ROOT, run.day) });
  report.run = run;
  report.season.calendar = calendar;
  // The ratings read this report as built (before the D8 values are taken out).
  const forRatings = structuredClone(report);
  const first = !rel.includes('/runs/');
  const pot = report.regions.find(r => r.id === 'potomac');
  takeD8(pot?.season, 'report', d8);
  if (first) {
    // The day's caption and card (the card's image is not rendered here:
    // it is drawn from this SVG).
    const address = config.page_address || '';
    const cap = caption(report, { address });
    const before = captionBefore(report, cap);
    once = { rel, removed: before.split('\n').length - cap.split('\n').length, same: warningsOnce(before) === cap };
    const svg = cardSvg(report, { address });
    report.card = { caption: before, fingerprint: null, image: `archive/${run.day.replaceAll('-', '/')}/card.png` };
    parts.caption = sha(before);
    parts.card_svg = sha(svg);
  } else {
    const d = readJson(path.join(ROOT, 'archive', rel.split('/runs/')[0], 'report.json'));
    report.card = d.card;
    report.post = d.post;
  }
  parts.report = sha(canonical(report));

  // The Hot Map's ratings, as runDay (and rebuildMap) build them.
  const places = readJson(path.join(ROOT, 'site', 'map', 'places.json'));
  const rulesList = loadRules(path.join(ROOT, 'rules'));
  const ratings = buildRatings({ rulesList, places, report: forRatings, raw, calendar, now, yesterday: previousRatings(ROOT, forRatings.day), agencies: agenciesOf(config), placeAgency: placeAgenciesOf(loadGroup(ROOT, "md").group) });
  for (const r of Object.values(ratings)) r.run = run;

  // The page's map files, written by writeMapData into a scratch copy.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-md-'));
  try {
    fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'rules', 'shared'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'config', 'stations.json'), path.join(tmp, 'config', 'stations.json'));
    for (const f of fs.readdirSync(path.join(ROOT, 'rules', 'shared'))) fs.copyFileSync(path.join(ROOT, 'rules', 'shared', f), path.join(tmp, 'rules', 'shared', f));
    writeMapData(tmp, ratings, rulesList);
    const map = path.join(tmp, 'site', 'map');
    for (const sub of ['ratings', 'rules']) {
      for (const f of fs.readdirSync(path.join(map, sub)).sort()) {
        const v = readJson(path.join(map, sub, f));
        if (sub === 'ratings' && f === 'index.json') {
          for (const [d, g] of Object.entries(v.season || {})) { takeD8(g.potomac, `index ${d}`, d8); takeD8b(g, `index ${d}`, d8b); }
          for (const sp of v.species || []) takeD8b(sp.regions, `index ${sp.species}`, d8b);
        }
        if (sub === 'ratings' && f !== 'index.json' && f !== 'stations.json') {
          for (const [d, g] of Object.entries(v.gate || {})) { takeD8(g.regions?.potomac, `${f} gate ${d}`, d8); takeD8b(g.regions, `${f} gate ${d}`, d8b); }
          for (const sp of v.spots || []) if ('sa' in sp) { d8b.places.push({ file: f, id: sp.id, sa: sp.sa, rated_hours: sp.sc.filter(x => x != null).length, peak: sp.peak }); delete sp.sa; }
        }
        parts[`${sub}/${f}`] = sha(canonical(v));
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { id: rel, parts, d8, d8b, once };
}

export const fileHash = rel => sha(fs.readFileSync(path.join(ROOT, rel)));

// Everything: { runs: { rel: { part: hash } }, static, page, d8: [distinct { line, link }], d8_count }.
export function computeAll() {
  const runs = {}, d8 = new Map(), d8bEntries = new Map(), d8bPlaces = new Map(), once = [];
  let count = 0, d8bCount = 0;
  for (const rel of RUNS) {
    const one = rebuildOne(rel);
    runs[rel] = one.parts;
    if (one.once) once.push(one.once);
    for (const x of one.d8) { count++; d8.set(`${x.line}\n${x.link}`, { line: x.line, link: x.link }); }
    for (const x of one.d8b.entries) { d8bCount++; const e = { key: x.key, status: x.status, ...(x.line ? { line: x.line, link: x.link } : {}) }; d8bEntries.set(JSON.stringify(e), e); }
    for (const x of one.d8b.places) d8bPlaces.set(`${x.file} ${x.id}`, { file: x.file, id: x.id, sa: x.sa, rated: Math.max(d8bPlaces.get(`${x.file} ${x.id}`)?.rated || 0, x.rated_hours), peak: x.peak ?? d8bPlaces.get(`${x.file} ${x.id}`)?.peak ?? null });
  }
  return {
    runs,
    static: Object.fromEntries(STATIC.map(f => [f, fileHash(f)])),
    page: Object.fromEntries(pageFiles().map(f => [f, fileHash(f)])),
    d8: [...d8.values()],
    d8_count: count,
    d8b: { entries: [...d8bEntries.values()], places: [...d8bPlaces.values()].sort((a, b) => a.id.localeCompare(b.id)), count: d8bCount },
    once,
  };
}

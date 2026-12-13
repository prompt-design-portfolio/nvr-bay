#!/usr/bin/env node
// The daily run: fetch, archive the raw answers, build the report, the card
// and the caption, and write the page's data. A day already in the archive is
// never overwritten.
//
//   node src/run.mjs                    today's report (the scheduled job)
//   node src/run.mjs --replay raw.json  build from recorded answers (tests, checks)
//   node src/run.mjs --record dir       only fetch and save the answers
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { plan, fetchAll } from './sources.mjs';
import { build } from './report.mjs';
import { caption, fingerprint } from './caption.mjs';
import { cardSvg, renderPng } from './card.mjs';
import { loadRules, predictionPlan, buildRatings, summary } from './hotmap.mjs';

export const EARLIEST = 4 * 60 + 30; // 4:30 am Maryland time
export const mdMinutes = d => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number); return h * 60 + m; };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

export function withoutSeries(report) {
  const r = structuredClone(report);
  for (const g of r.regions) for (const s of g.stations) if (s.readings.water_temperature) delete s.readings.water_temperature.series;
  return r;
}

// The archive keeps, for the Hot Map, the raw prediction answers (in
// raw.json.gz, or hot/predictions.json.gz for a day rated after its report)
// and each place's best score of the day (hot/peaks.json.gz). The full ratings
// are rebuilt from those when the page is published: the same inputs always
// give the same ratings.
const archiveDays = root => {
  const base = path.join(root, 'archive'), days = [];
  if (!fs.existsSync(base)) return days;
  for (const y of fs.readdirSync(base)) for (const m of fs.readdirSync(path.join(base, y))) for (const d of fs.readdirSync(path.join(base, y, m))) days.push(`${y}-${m}-${d}`);
  return days.sort();
};

// The places' best scores on the latest day before this one, for "what
// changed since yesterday", as { species: { spots: [{ id, peak }] } }.
export function previousRatings(root, day) {
  const prev = archiveDays(root).filter(d => d < day && fs.existsSync(path.join(dayDir(root, d), 'hot', 'peaks.json.gz'))).pop();
  if (!prev) return {};
  const peaks = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dayDir(root, prev), 'hot', 'peaks.json.gz')))).species;
  return Object.fromEntries(Object.entries(peaks).map(([sp, m]) => [sp, { spots: Object.entries(m).map(([id, peak]) => ({ id, peak })) }]));
}
function peaksOf(ratings) {
  return { format: 'nvr-hot-map-peaks/1', species: Object.fromEntries(Object.entries(ratings).map(([sp, r]) => [sp, Object.fromEntries(r.spots.filter(s => s.peak != null).map(s => [s.id, s.peak]))])),
    rules: Object.fromEntries(Object.values(ratings).map(r => [r.species, r.rules_version])) };
}

// The page's ratings for the latest archived day, rebuilt from the archive.
export function rebuildMap({ root = ROOT } = {}) {
  const placesPath = path.join(root, 'site', 'map', 'places.json');
  if (!fs.existsSync(placesPath)) return { none: 'no places file' };
  for (const day of archiveDays(root).reverse()) {
    const dir = dayDir(root, day);
    if (!fs.existsSync(path.join(dir, 'report.json'))) continue;
    const preds = path.join(dir, 'hot', 'predictions.json.gz');
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(fs.existsSync(preds) ? preds : path.join(dir, 'raw.json.gz'))));
    if (!Object.keys(raw).some(k => k.startsWith('hot:'))) continue;
    const report = readJson(path.join(dir, 'report.json'));
    const rulesList = loadRules(path.join(root, 'rules'));
    const calendar = readJson(path.join(root, 'season', 'striped-bass.json'));
    const now = new Date(readJsonMaybe(path.join(dir, 'hot', 'rated_at.json'))?.at || report.generated_at);
    const ratings = buildRatings({ rulesList, places: readJson(placesPath), report, raw, calendar, now, yesterday: previousRatings(root, day) });
    writeMapData(root, ratings, rulesList);
    return { day, species: Object.keys(ratings).length };
  }
  return { none: 'no archived day has Hot Map predictions' };
}
const readJsonMaybe = p => (fs.existsSync(p) ? readJson(p) : null);

export function dayDir(root, day) { const [y, m, d] = day.split('-'); return path.join(root, 'archive', y, m, d); }

export function previousReport(root, day) {
  const base = path.join(root, 'archive');
  if (!fs.existsSync(base)) return null;
  const days = [];
  for (const y of fs.readdirSync(base)) for (const m of fs.readdirSync(path.join(base, y))) for (const d of fs.readdirSync(path.join(base, y, m)))
    if (`${y}-${m}-${d}` < day && fs.existsSync(path.join(base, y, m, d, 'report.json'))) days.push(path.join(base, y, m, d, 'report.json'));
  return days.length ? readJson(days.sort().pop()) : null;
}

// Everything for one day, written once. Returns the report.
export async function runDay({ root = ROOT, raw, now, write = true, png = true }) {
  const config = readJson(path.join(root, 'config', 'stations.json'));
  const calendar = readJson(path.join(root, 'season', 'striped-bass.json'));
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const dir = dayDir(root, day);
  if (write && fs.existsSync(path.join(dir, 'report.json'))) return { already: true, day, dir };
  const placesPath = path.join(root, 'site', 'map', 'places.json');
  const places = fs.existsSync(placesPath) ? readJson(placesPath) : null;
  if (!raw) {
    raw = await fetchAll(plan(config, now));
    // The Hot Map's tide and current predictions, fetched with the rest so
    // the day's archive holds every answer the ratings came from.
    if (places) Object.assign(raw, await fetchAll(predictionPlan(places, now)));
  }
  const report = build({ raw, config, calendar, now, previous: previousReport(root, day) });
  const cap = caption(report, { address: config.page_address || '' });
  const svg = cardSvg(report, { address: config.page_address || '' });
  const image = png ? await renderPng(svg, root) : null;
  report.card = { caption: cap, fingerprint: image ? fingerprint(image, cap) : null, image: `archive/${day.replaceAll('-', '/')}/card.png` };
  // The Hot Map's ratings, built only when the day's answers include its
  // predictions (a replay of an older day without them builds none).
  const hot = places && Object.keys(raw).some(k => k.startsWith('hot:'));
  const rulesList = hot ? loadRules(path.join(root, 'rules')) : [];
  const ratings = hot
    ? buildRatings({ rulesList, places, report, raw, calendar, now, yesterday: write ? previousRatings(root, day) : {} })
    : null;
  if (!write) return { report, svg, image, cap, ratings };
  fs.mkdirSync(dir, { recursive: true });
  const once = (name, data) => fs.writeFileSync(path.join(dir, name), data, { flag: 'wx' }); // fails if it exists
  // The raw answers, compressed (about a tenth of the size), and the report
  // without the month of hourly readings, which the raw answers already hold.
  once('raw.json.gz', zlib.gzipSync(JSON.stringify(raw)));
  once('report.json', JSON.stringify(withoutSeries(report), null, 1));
  once('caption.txt', cap);
  once('card.svg', svg);
  if (image) once('card.png', image);
  if (ratings) {
    fs.mkdirSync(path.join(dir, 'hot'), { recursive: true });
    once(path.join('hot', 'peaks.json.gz'), zlib.gzipSync(JSON.stringify(peaksOf(ratings))));
  }
  // The page's copy of today (replaced each day; the archive keeps every day).
  const site = path.join(root, 'site', 'data');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, 'latest.json'), JSON.stringify(report));
  if (image) fs.writeFileSync(path.join(site, 'card.png'), image);
  if (ratings) writeMapData(root, ratings, rulesList);
  return { report, dir, ratings };
}

export async function ratingsOnly({ root = ROOT, now, raw = null }) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const dir = dayDir(root, day);
  if (fs.existsSync(path.join(dir, 'hot'))) return { already: true, day };
  const report = readJson(path.join(dir, 'report.json'));
  const places = readJson(path.join(root, 'site', 'map', 'places.json'));
  const calendar = readJson(path.join(root, 'season', 'striped-bass.json'));
  const rulesList = loadRules(path.join(root, 'rules'));
  if (!raw) raw = await fetchAll(predictionPlan(places, now));
  const ratings = buildRatings({ rulesList, places, report, raw, calendar, now, yesterday: previousRatings(root, day) });
  fs.mkdirSync(path.join(dir, 'hot'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hot', 'predictions.json.gz'), zlib.gzipSync(JSON.stringify(raw)), { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'hot', 'rated_at.json'), JSON.stringify({ at: now.toISOString() }), { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'hot', 'peaks.json.gz'), zlib.gzipSync(JSON.stringify(peaksOf(ratings))), { flag: 'wx' });
  writeMapData(root, ratings, rulesList);
  return { day, ratings, predictions: Object.keys(raw).length, failed: Object.values(raw).filter(r => r.status !== 200).length };
}

// The page's copy of today's ratings, the rules as the page reads them, and
// an index of species.
export function writeMapData(root, ratings, rulesList) {
  const map = path.join(root, 'site', 'map');
  fs.mkdirSync(path.join(map, 'ratings'), { recursive: true });
  fs.mkdirSync(path.join(map, 'rules'), { recursive: true });
  for (const [sp, r] of Object.entries(ratings)) fs.writeFileSync(path.join(map, 'ratings', `${sp}.json`), JSON.stringify(r));
  for (const r of rulesList) fs.writeFileSync(path.join(map, 'rules', `${r.species}.json`), JSON.stringify(r, null, 1));
  // Station positions for the map's layers, from the configuration: a buoy
  // NOAA has pulled for winter, or one a report was built without, still has
  // its true place on the map (grey, not reporting).
  const pos = {};
  (function walk(o) { if (Array.isArray(o)) return o.forEach(walk); if (o && typeof o === 'object') { if (o.id && o.lat != null && o.lon != null) pos[o.id] = { lat: o.lat, lon: o.lon }; Object.values(o).forEach(walk); } })(readJson(path.join(root, 'config', 'stations.json')));
  fs.writeFileSync(path.join(map, 'ratings', 'stations.json'), JSON.stringify(pos));
  const first = Object.values(ratings)[0];
  fs.writeFileSync(path.join(map, 'ratings', 'index.json'), JSON.stringify({
    format: 'nvr-hot-map-index/1', day: first?.day, generated_at: first?.generated_at,
    species: rulesList.map(r => summary(ratings[r.species], r)),
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = arg('--now') ? new Date(arg('--now')) : new Date();
  if (process.argv.includes('--rebuild-map')) {
    const out = rebuildMap();
    console.log(out.none ? `Hot Map: nothing rebuilt (${out.none}).` : `Hot Map: ratings for ${out.day} rebuilt from the archive (${out.species} species).`);
  } else if (process.argv.includes('--ratings-only')) {
    // The Hot Map's ratings for a day whose report is already in the
    // archive (the first day, or after a rules change): the archived report
    // plus freshly fetched predictions, kept beside it in the archive.
    const out = await ratingsOnly({ now });
    console.log(out.already ? `Ratings for ${out.day} are already in the archive.` : `Ratings for ${out.day}: ${Object.keys(out.ratings).length} species, ${out.predictions} prediction answers (${out.failed} failed).`);
  } else if (arg('--record')) {
    const config = readJson(path.join(ROOT, 'config', 'stations.json'));
    const raw = await fetchAll(plan(config, now));
    const placesPath = path.join(ROOT, 'site', 'map', 'places.json');
    if (fs.existsSync(placesPath)) Object.assign(raw, await fetchAll(predictionPlan(readJson(placesPath), now)));
    fs.mkdirSync(arg('--record'), { recursive: true });
    fs.writeFileSync(path.join(arg('--record'), 'raw.json'), JSON.stringify(raw));
    const bad = Object.values(raw).filter(r => r.status !== 200);
    console.log(`Recorded ${Object.keys(raw).length} answers at ${now.toISOString()}; ${bad.length} failed.`);
    for (const b of bad) console.log(`  ${b.key}: ${b.error || b.status}`);
  } else if (!arg('--replay') && !arg('--now') && !process.argv.includes('--any-time') && mdMinutes(now) < EARLIEST) {
    // The schedule runs in UTC, so it fires at several times; before 4:30 am
    // Maryland time the Weather Service's morning forecast is not out yet.
    console.log('Before 4:30 am in Maryland: waiting for a later run.');
  } else {
    const raw = arg('--replay') ? readJson(arg('--replay')) : null;
    const out = await runDay({ raw, now });
    if (out.already) console.log(`The report for ${out.day} is already in the archive; nothing changed.`);
    else {
      const r = out.report;
      console.log(`${r.title}: written to ${path.relative(ROOT, out.dir)}.`);
      console.log(r.post.skip ? `Post: skipped (${r.post.reasons.join('; ')}).` : 'Post: ready.');
      for (const h of r.health) console.log(`  ${h.name}: ${h.ok} reporting, ${h.failed} not${h.notes.length ? ` (${h.notes.join('; ')})` : ''}`);
    }
  }
}

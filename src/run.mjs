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
  if (!raw) raw = await fetchAll(plan(config, now));
  const report = build({ raw, config, calendar, now, previous: previousReport(root, day) });
  const cap = caption(report, { address: config.page_address || '' });
  const svg = cardSvg(report, { address: config.page_address || '' });
  const image = png ? await renderPng(svg, root) : null;
  report.card = { caption: cap, fingerprint: image ? fingerprint(image, cap) : null, image: `archive/${day.replaceAll('-', '/')}/card.png` };
  if (!write) return { report, svg, image, cap };
  fs.mkdirSync(dir, { recursive: true });
  const once = (name, data) => fs.writeFileSync(path.join(dir, name), data, { flag: 'wx' }); // fails if it exists
  // The raw answers, compressed (about a tenth of the size), and the report
  // without the month of hourly readings, which the raw answers already hold.
  once('raw.json.gz', zlib.gzipSync(JSON.stringify(raw)));
  once('report.json', JSON.stringify(withoutSeries(report), null, 1));
  once('caption.txt', cap);
  once('card.svg', svg);
  if (image) once('card.png', image);
  // The page's copy of today (replaced each day; the archive keeps every day).
  const site = path.join(root, 'site', 'data');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, 'latest.json'), JSON.stringify(report));
  if (image) fs.writeFileSync(path.join(site, 'card.png'), image);
  return { report, dir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = arg('--now') ? new Date(arg('--now')) : new Date();
  if (arg('--record')) {
    const config = readJson(path.join(ROOT, 'config', 'stations.json'));
    const raw = await fetchAll(plan(config, now));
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

#!/usr/bin/env node
// One update: fetch, archive the raw answers, build the report and the Hot
// Map's ratings from the same answers and the same season calendar, and write
// the page's data. Three updates a day (src/runs.mjs); an update already in
// the archive is never redone and nothing archived is ever overwritten.
//
//   node src/run.mjs                    the update that is due (the scheduled job)
//   node src/run.mjs --rebuild-map      the page's ratings, from the latest archived update
//   node src/run.mjs --record dir       only fetch and save the answers
//   node src/run.mjs --replay raw.json --now 2026-12-15T03:20:00Z --no-archive
//                                       a full local snapshot (latest.json, ratings,
//                                       rules, fc/measured.json) from recorded answers
//                                       as of that moment, without touching the archive
//
// --replay with --now and without --no-archive archives the replay as the
// update due at that moment (tests use a temporary copy of the folder).
//
// --run 2026-12-17T19:45 makes that update, whatever the clock says (the
// scheduled job runs every other group with Maryland's update id).
//
// --group <id> runs any of these for one group (config/groups/<id>.json):
// its own stations, places, rules and report, written to its own files.
// Without it, Maryland ("md"), exactly as before. A group that is not
// public writes only under preview/site/ (src/groups.mjs outPaths), and
// is used with --no-archive or --record; the scheduled job runs only the
// public groups (node src/groups.mjs --public).
import { writeGroupAbout } from './about-group.mjs';
import fs from 'node:fs';
import YAML from 'yaml';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { plan, fetchAll } from './sources.mjs';
import { build } from './report.mjs';
import { caption, fingerprint } from './caption.mjs';
import { cardSvg, renderPng } from './card.mjs';
import { loadRules, predictionPlan, buildRatings, summary, peakWords } from './hotmap.mjs';
import { slotFor, runById, dayDir, runDir, isArchived, archivedRuns, latestRun, readGz, mdMinutes } from './runs.mjs';
import { measured } from './buoys.mjs';
import { listGroups, loadGroup, outPaths } from './groups.mjs';

export { dayDir, mdMinutes };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

export function withoutSeries(report) {
  const r = structuredClone(report);
  for (const g of r.regions) for (const s of g.stations) if (s.readings.water_temperature) delete s.readings.water_temperature.series;
  return r;
}

const archiveDays = (root, group = 'md') => [...new Set(archivedRuns(root, group).map(r => r.day))];

// Only Maryland's update makes the day's card, caption and post (owners'
// Stage 1 decision D13, 17 Dec 2026: the card is laid out for Maryland's
// four parts of the Bay). Another group is on the map only.
export const postsDaily = group => group === 'md';
// The agency of each part of a group's Bay, for the striped bass gate.
export const agenciesOf = config => Object.fromEntries(config.regions.filter(r => r.agency).map(r => [r.id, r.agency]));
// Places whose water another agency regulates, for the striped bass season
// only (the group file's `place_agency`; src/hotmap.mjs buildRatings).
export const placeAgenciesOf = group => Object.fromEntries((group.place_agency || []).map(p => [p.id, p.agency]));

// The places' best scores on the latest day before this one, for "what
// changed since yesterday", as { species: { spots: [{ id, peak }] } }.
export function previousRatings(root, day, group = 'md') {
  const prev = archiveDays(root, group).filter(d => d < day && fs.existsSync(path.join(dayDir(root, d, group), 'hot', 'peaks.json.gz'))).pop();
  if (!prev) return {};
  const file = readGz(path.join(dayDir(root, prev, group), 'hot', 'peaks.json.gz'));
  // `cut`: that day's cut points (out of 100), kept since version 0.4 of the rules, so
  // yesterday's best is named with yesterday's grades. Days kept before
  // have none, and the page then says nothing about the change.
  // `partial`: the places whose best that day was a partial rating (since
  // version 0.5), so their word is held at the cap as it was that day.
  // `words`: each place's best word that day as the page showed it, with
  // that day's hour caps for partial ratings (since 16 Dec 2026); days kept
  // before have none (hotmap.mjs yesterdayWords).
  return Object.fromEntries(Object.entries(file.species).map(([sp, m]) => { const pp = new Set(file.partial?.[sp] || []), w = file.words?.[sp] || {}; return [sp, { spots: Object.entries(m).map(([id, peak]) => ({ id, peak, ...(pp.has(id) ? { pp: 1 } : {}), ...(w[id] ? { w: w[id] } : {}) })), cut: file.cuts?.[sp] || null }]; }));
}
function peaksOf(ratings, rulesList = []) {
  return { format: 'nvr-hot-map-peaks/1', species: Object.fromEntries(Object.entries(ratings).map(([sp, r]) => [sp, Object.fromEntries(r.spots.filter(s => s.peak != null).map(s => [s.id, s.peak]))])),
    rules: Object.fromEntries(Object.values(ratings).map(r => [r.species, r.rules_version])),
    cuts: Object.fromEntries(Object.values(ratings).map(r => [r.species, r.cuts?.[r.day] || null])),
    partial: Object.fromEntries(Object.values(ratings).map(r => [r.species, r.spots.filter(s => s.pp && s.peak != null).map(s => s.id)])),
    words: Object.fromEntries(Object.values(ratings).map(r => { const rules = rulesList.find(x => x.species === r.species); return [r.species, rules ? peakWords(r, rules) : {}]; })) };
}

// The season calendar an update used. Kept in its report, so the ratings
// rebuilt later (a rules change, a page publish) use the same calendar as
// the report's striped bass line, never a newer one. A report kept before
// the calendar was stored in it (before 15 Dec 2026) takes the calendar file
// as it is now, for every day, its own included; the page then shows the
// striped bass line from the ratings' own calendar (index.json `season`), on
// the spot cards and in the Report alike, so the two always say the same
// for the same day (red team P35). No rule is ever filled in: a day or part
// of the Bay the file does not cover stays "check Maryland DNR".
export function calendarOf(report, root) {
  if (report.season?.calendar) return report.season.calendar;
  return readJson(path.join(root, 'season', 'striped-bass.json'));
}

// The page's ratings for the latest archived update, rebuilt from its report,
// its raw answers and its own season calendar, with today's rules. Never
// fetches anything.
export function rebuildMap({ root = ROOT, group = 'md' } = {}) {
  const { group: g, config } = loadGroup(root, group);
  const paths = outPaths(root, g);
  const placesPath = paths.places;
  if (!fs.existsSync(placesPath)) return { none: 'no places file' };
  for (const run of archivedRuns(root, group).reverse()) {
    const src = run.predictions || run.raw;
    if (!fs.existsSync(src)) continue;
    const raw = readGz(src);
    if (!Object.keys(raw).some(k => k.startsWith('hot:'))) continue;
    const report = readJson(run.report);
    const rulesList = loadRules(path.join(root, 'rules'), group);
    const rated = run.legacy ? readJsonMaybe(path.join(run.dir, 'hot', 'rated_at.json'))?.at : null;
    const now = new Date(rated || report.generated_at);
    const ratings = buildRatings({ rulesList, places: readJson(placesPath), report, raw, calendar: calendarOf(report, root), now, yesterday: previousRatings(root, report.day, group), agencies: agenciesOf(config), placeAgency: placeAgenciesOf(g) });
    // Days archived before updates had ids: the update their report's time falls in.
    const runInfo = report.run || slotFor(new Date(report.generated_at));
    for (const r of Object.values(ratings)) r.run = runInfo;
    writeMapData(root, ratings, rulesList, group === 'md' ? {} : { ratingsDir: paths.ratings, rulesDir: paths.rules, config });
    return { day: report.day, run: runInfo.id, species: Object.keys(ratings).length };
  }
  return { none: 'no archived update has Hot Map predictions' };
}
const readJsonMaybe = p => (fs.existsSync(p) ? readJson(p) : null);

export function previousReport(root, day, group = 'md') {
  const days = archiveDays(root, group).filter(d => d < day && fs.existsSync(path.join(dayDir(root, d, group), 'report.json')));
  return days.length ? readJson(path.join(dayDir(root, days.at(-1), group), 'report.json')) : null;
}

// One update. `run` is the update due at `now` unless given. With
// archive: false nothing under archive/ is read for "already done" or
// written; the page's files are still written unless write is false.
// The day's first update writes the day's files exactly as the once-a-day
// report did (raw answers, report, caption, card); later updates keep their
// own raw answers and report under runs/HHMM/ and never touch the day's card
// or caption, which are what the social agent posts.
export async function runDay({ root = ROOT, raw, now, run = slotFor(now), write = true, archive = write, png = true, group: gid = 'md' }) {
  const { group, config } = loadGroup(root, gid);
  const paths = outPaths(root, group);
  const daily = postsDaily(gid);
  const calendar = readJson(path.join(root, 'season', 'striped-bass.json'));
  if (archive && group.public !== true) throw new Error(`Group ${gid} is not public, so it is never archived; run it with archive: false.`);
  const dir = dayDir(root, run.day, gid);
  if (archive && isArchived(root, run, gid)) return { already: true, day: run.day, dir, run };
  const placesPath = paths.places;
  const places = fs.existsSync(placesPath) ? readJson(placesPath) : null;
  if (!raw) {
    raw = await fetchAll(plan(config, now));
    // The Hot Map's tide and current predictions, fetched with the rest so
    // the archive holds every answer the ratings came from.
    if (places) Object.assign(raw, await fetchAll(predictionPlan(places, now)));
  }
  const report = build({ raw, config, calendar, now, previous: previousReport(root, run.day, gid), byAgency: gid !== 'md' });
  report.run = run;
  report.season.calendar = calendar;
  if (gid !== 'md') {
    // Another group's report names its own water and is not posted (D13).
    report.group = { id: group.id, name: group.name, public: group.public === true };
    report.title = report.title.replace('Chesapeake Bay report', `${group.name} report`);
    report.post = { skip: true, reasons: ['the daily card and post are made from Maryland\u2019s report only, owners\u2019 Stage 1 decision D13'] };
  }
  const dayReport = path.join(dir, 'report.json');
  const first = !fs.existsSync(dayReport);
  let cap = null, svg = null, image = null;
  if (daily && first) {
    cap = caption(report, { address: config.page_address || '' });
    svg = cardSvg(report, { address: config.page_address || '' });
    image = png ? await renderPng(svg, root) : null;
    report.card = { caption: cap, fingerprint: image ? fingerprint(image, cap) : null, image: `archive/${run.day.replaceAll('-', '/')}/card.png` };
  } else if (daily) {
    // A later update shows the day's card and its post decision, unchanged,
    // so the page, NVR HQ and the archive all name the same card.
    const d = readJson(dayReport);
    report.card = d.card;
    report.post = d.post;
  }
  // The Hot Map's ratings, built only when the answers include its
  // predictions (a replay of an older day without them builds none), from
  // the same report and calendar as the striped bass line.
  const hot = places && Object.keys(raw).some(k => k.startsWith('hot:'));
  const rulesList = hot ? loadRules(path.join(root, 'rules'), gid) : [];
  const ratings = hot
    ? buildRatings({ rulesList, places, report, raw, calendar, now, yesterday: previousRatings(root, report.day, gid), agencies: agenciesOf(config), placeAgency: placeAgenciesOf(group) })
    : null;
  if (ratings) for (const r of Object.values(ratings)) r.run = run;
  if (!write) return { report, svg, image, cap, ratings, run, first, group: gid };
  if (archive) {
    const once = (d, name, data) => { fs.mkdirSync(path.dirname(path.join(d, name)), { recursive: true }); fs.writeFileSync(path.join(d, name), data, { flag: 'wx' }); }; // fails if it exists
    const rd = runDir(root, run, gid);
    if (first) {
      // The raw answers, compressed (about a tenth of the size), and the
      // report without the month of hourly readings, which the raw answers
      // already hold.
      once(dir, 'raw.json.gz', zlib.gzipSync(JSON.stringify(raw)));
      once(dir, 'report.json', JSON.stringify(withoutSeries(report), null, 1));
      if (daily) {
        once(dir, 'caption.txt', cap);
        once(dir, 'card.svg', svg);
        if (image) once(dir, 'card.png', image);
      }
      if (ratings) once(dir, path.join('hot', 'peaks.json.gz'), zlib.gzipSync(JSON.stringify(peaksOf(ratings, rulesList))));
    } else {
      once(rd, 'raw.json.gz', zlib.gzipSync(JSON.stringify(raw)));
      once(rd, 'report.json', JSON.stringify(withoutSeries(report), null, 1));
    }
    once(rd, 'run.json', JSON.stringify({ format: 'nvr-bay-run/1', ...run, made: report.generated_at, first_of_day: first }, null, 1));
  }
  // The page's copy of the latest update (the archive keeps every one). The
  // page's card changes only with the day's first update.
  fs.mkdirSync(path.dirname(paths.report), { recursive: true });
  fs.writeFileSync(paths.report, JSON.stringify(report));
  if (image && archive) fs.writeFileSync(path.join(path.dirname(paths.report), 'card.png'), image);
  if (ratings) writeMapData(root, ratings, rulesList, gid === 'md' ? {} : { ratingsDir: paths.ratings, rulesDir: paths.rules, config });
  // The page's list of groups and their parts of the Bay: written by a
  // public group's update, listing the public groups only (Maryland alone
  // until Virginia is switched on). A preview writes its own
  // (tools/preview.mjs).
  if (group.public === true) writeRegionsIndex(path.join(root, 'site', 'data', 'regions.json'), regionsIndex(root, listGroups(root).filter(g => g.public === true)));
  // Another public group's lines for the How it works page (site/map/about.js).
  if (group.public === true && gid !== 'md') writeGroupAbout(root, group, path.join(root, 'site', 'map', `about-${gid}.json`));
  return { report, dir: first ? dir : runDir(root, run, gid), ratings, run, first, group: gid, raw };
}

// The page's list of groups: for each, its name, its files (paths under
// site/), its map view and its parts of the Bay with their agency. The page
// builds its region chips from this and loads a group's files only when one
// of its parts is chosen. { format, groups: [...], agencies: { id: { name, link } } }.
export function regionsIndex(root, groups) {
  const agencies = readJsonMaybe(path.join(root, 'config', 'agencies.json'))?.agencies || {};
  const strip = o => JSON.parse(JSON.stringify(o, (k, v) => (k === '_about' ? undefined : v)));
  const used = new Set();
  const out = groups.map(g => {
    const { config } = loadGroup(root, g.id);
    // A part's name and chip label: the group file's (Maryland's chips keep
    // the page's names), its agency from the loader.
    const regions = config.regions.map(r => {
      const gr = (g.regions || []).find(x => typeof x === 'object' && x.id === r.id) || {};
      if (r.agency) used.add(r.agency);
      return { id: r.id, name: gr.name || r.name, short: gr.short || r.short || gr.name || r.name, agency: r.agency || 'md-dnr' };
    });
    return { id: g.id, name: g.name, default_region: g.default_region || regions[0]?.id || null, files: g.files || {}, map: strip(g.map || {}), regions };
  });
  return {
    format: 'nvr-bay-regions/1',
    groups: out,
    agencies: Object.fromEntries([...used].filter(a => agencies[a]).map(a => [a, { name: agencies[a].name, ...(agencies[a].full_name ? { full_name: agencies[a].full_name } : {}), link: agencies[a].link }])),
  };
}
export function writeRegionsIndex(file, index) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(index, null, 1) + '\n');
}

// The page's copy of the latest ratings, the rules as the page reads them,
// and an index of species. Maryland's go to site/map/ratings and
// site/map/rules, with station positions from config/stations.json, as
// always; another group passes its own folders and configuration.
export function writeMapData(root, ratings, rulesList, { ratingsDir = path.join(root, 'site', 'map', 'ratings'), rulesDir = path.join(root, 'site', 'map', 'rules'), config = null } = {}) {
  fs.mkdirSync(ratingsDir, { recursive: true });
  fs.mkdirSync(rulesDir, { recursive: true });
  for (const [sp, r] of Object.entries(ratings)) fs.writeFileSync(path.join(ratingsDir, `${sp}.json`), JSON.stringify(r));
  for (const r of rulesList) fs.writeFileSync(path.join(rulesDir, `${r.species}.json`), JSON.stringify(r, null, 1));
  // The settings for the wind and warning flags beside a rating (shared by
  // every species; they never change a score).
  const cond = path.join(root, 'rules', 'shared', 'conditions.yaml');
  if (fs.existsSync(cond)) fs.writeFileSync(path.join(rulesDir, 'conditions.json'), JSON.stringify(YAML.parse(fs.readFileSync(cond, 'utf8')), null, 1));
  // Station positions for the map's layers, from the configuration: a buoy
  // NOAA has pulled for winter, or one a report was built without, still has
  // its true place on the map (grey, not reporting).
  const pos = {};
  (function walk(o) { if (Array.isArray(o)) return o.forEach(walk); if (o && typeof o === 'object') { if (o.id && o.lat != null && o.lon != null) pos[o.id] = { lat: o.lat, lon: o.lon }; Object.values(o).forEach(walk); } })(config || readJson(path.join(root, 'config', 'stations.json')));
  fs.writeFileSync(path.join(ratingsDir, 'stations.json'), JSON.stringify(pos));
  const first = Object.values(ratings)[0];
  fs.writeFileSync(path.join(ratingsDir, 'index.json'), JSON.stringify({
    format: 'nvr-hot-map-index/1', day: first?.day, generated_at: first?.generated_at, run: first?.run || null,
    species: rulesList.map(r => summary(ratings[r.species], r)),
    season: seasonLines(ratings, rulesList),
  }));
}

// The striped bass line for each day and part of the Bay, exactly as the
// ratings' gate has it (the same calendar, the same update): the page shows
// this one source on the spot cards and in the Report (red team P35).
export function seasonLines(ratings, rulesList) {
  const r = rulesList.find(x => x.season_calendar && ratings[x.species]);
  if (!r) return null;
  return Object.fromEntries(Object.entries(ratings[r.species].gate || {}).map(([d, g]) => [d,
    Object.fromEntries(Object.entries(g.regions).filter(([, v]) => v.line && v.link).map(([k, v]) => [k, { status: v.status, line: v.line, link: v.link }]))]));
}

// The buoys' last 24 hours for the forecast tables and graphs, from the same
// raw answers as the report (src/buoys.mjs explains).
export function writeMeasured(root, out, { raw, now, run, group = 'md' }) {
  const config = group === 'md' ? readJson(path.join(root, 'config', 'stations.json')) : loadGroup(root, group).config;
  const m = measured(config, raw, now, run);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'measured.json'), JSON.stringify(m));
  return m;
}

// For the job's later steps: whether an update ran, and its id.
function tellJob(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = arg('--now') ? new Date(arg('--now')) : new Date();
  if (Number.isNaN(now.getTime())) { console.error('--now is not a readable time.'); process.exit(2); }
  const gid = arg('--group') || 'md';
  let loaded;
  try { loaded = loadGroup(ROOT, gid); } catch (e) { console.error(e.message); process.exit(2); }
  const paths = outPaths(ROOT, loaded.group);
  const rel = p => path.relative(ROOT, p);
  if (process.argv.includes('--rebuild-map')) {
    const out = rebuildMap({ group: gid });
    console.log(out.none ? `Hot Map: nothing rebuilt (${out.none}).` : `Hot Map: ratings for update ${out.run} rebuilt from the archive (${out.species} species).`);
  } else if (arg('--record')) {
    const raw = await fetchAll(plan(loaded.config, now));
    if (fs.existsSync(paths.places)) Object.assign(raw, await fetchAll(predictionPlan(readJson(paths.places), now)));
    else console.log(`No places file at ${rel(paths.places)}: recorded without the Hot Map's predictions.`);
    fs.mkdirSync(arg('--record'), { recursive: true });
    fs.writeFileSync(path.join(arg('--record'), 'raw.json'), JSON.stringify(raw));
    const bad = Object.values(raw).filter(r => r.status !== 200);
    console.log(`Recorded ${Object.keys(raw).length} answers at ${now.toISOString()}; ${bad.length} failed.`);
    for (const b of bad) console.log(`  ${b.key}: ${b.error || b.status}`);
  } else {
    const archive = !process.argv.includes('--no-archive');
    if (arg('--replay') && !arg('--now')) { console.error('--replay needs --now, the moment the answers were recorded.'); process.exit(2); }
    // A group the public does not see yet is never archived (the archive is
    // published with the repository): preview it with --no-archive.
    if (archive && loaded.group.public !== true) { console.error(`Group ${gid} is not public: run it with --no-archive (it writes only under preview/site/).`); process.exit(2); }
    const raw = arg('--replay') ? readJson(arg('--replay')) : null;
    // --run <id>: this update, whatever the clock says by now. The scheduled
    // job gives another group Maryland's update id, so both groups (and the
    // forecast, built with the same id) are always the same update, even if
    // Maryland's steps run past the next update's start.
    const run = arg('--run') ? runById(arg('--run')) : null;
    if (arg('--run') && !run) { console.error(`--run ${arg('--run')} is not one of the day's updates (for example 2026-12-17T19:45).`); process.exit(2); }
    const out = await runDay({ raw, now, archive, group: gid, ...(run ? { run } : {}) });
    if (out.already) {
      console.log(`Update ${out.run.id} is already in the archive; nothing changed. Next update ${out.run.next.id}.`);
      tellJob({ ran: 'false', run_id: out.run.id });
    } else {
      const r = out.report;
      if (!archive) {
        // The answers this run used: the replayed ones, or the ones it fetched.
        const m = writeMeasured(ROOT, paths.forecast, { raw: raw || out.raw || {}, now, run: out.run, group: gid });
        console.log(`${r.title}, update ${out.run.id}: local snapshot written to ${rel(paths.report)}, ${rel(paths.ratings)}, ${rel(paths.rules)} and ${rel(path.join(paths.forecast, 'measured.json'))} (${Object.keys(m.stations).length} buoys). The archive was not touched.`);
      } else console.log(`${r.title}, update ${out.run.id}: written to ${rel(out.dir)}${out.first && postsDaily(gid) ? ' (the day\'s first update: card and caption)' : ''}.`);
      console.log(r.post.skip ? `Post: skipped (${r.post.reasons.join('; ')}).` : 'Post: ready.');
      for (const h of r.health) console.log(`  ${h.name}: ${h.ok} reporting, ${h.failed} not${h.notes.length ? ` (${h.notes.join('; ')})` : ''}`);
      tellJob({ ran: 'true', run_id: out.run.id });
    }
  }
}

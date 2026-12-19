#!/usr/bin/env node
// The light refresh (owners, 18 Dec 2026): every hour at :30 from 5:30 am
// to 6:30 pm Maryland time, except 12:30 pm (the full update's), the page's
// measured readings and the Weather Service's warnings are read again and
// published as one small file per public group, data/live.json (Maryland)
// and data/live-<g>.json, next to the full update's files.
//
// What it never does, and why:
// - It never changes the report, the ratings, the forecast or the update id.
//   It publishes the very site the full update (or a code publish) put live,
//   downloaded byte for byte (src/light-site.mjs), with only data/live*.json
//   added. A grade comes only from a full update.
// - Its file never uses the field "run", so the page's check that every part
//   comes from one update (map.js partsNote) is untouched. It names the full
//   update it sits on as "base_run".
// - It checks every value with the full update's own code (judge,
//   stationReadings, the agreement pairs, the alert parsing and expiry): the
//   same ranges, freshness and flags. Nothing is estimated or carried
//   forward; a failed reading says "not reporting since ..." with its last
//   good time, which is a time a source really gave. No AI.
// - It never commits and adds nothing to the archive. Each run's trimmed
//   answers and files are kept as a GitHub artifact for 3 days; the next full
//   update collects the day's into archive/YYYY/MM/DD/light.json.gz
//   (src/light-day.mjs).
//
//   node src/light.mjs --should-run [--now ISO]
//        whether a light refresh should run now (outputs go, slot, key, day, label)
//   node src/light.mjs --build --site DIR [--slot HH:MM] [--day YYYY-MM-DD] [--history DIR]
//        fetch, check and write DIR/data/live*.json and the run's history record
//   ... --build ... --replay answers.json [--now ISO]
//        the same from recorded answers, fetching nothing: a file of one set
//        of answers (src/run.mjs --record's raw.json) for every group, or a
//        list of sets, one per public group in their order (Maryland first),
//        each group answered only from its own set
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as P from './parse.mjs';
import * as W from './words.mjs';
import { judge, stationReadings, zonePage } from './report.mjs';
import { plan, fetchAll } from './sources.mjs';
import { SLOTS, slotFor, isArchived, mdMinutes, mdAt } from './runs.mjs';
import { listGroups, loadGroup } from './groups.mjs';
import { mdDate, mdStamp, fmtTime } from './time.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORMAT = 'nvr-live/1';

// 5:30, 6:30 ... 11:30 am and 1:30 ... 6:30 pm: 13 a day. 12:30 pm is the
// full update's own slot (owners, 18 Dec 2026).
export const LIGHT_SLOTS = [5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18].map(h => ({ key: `${String(h).padStart(2, '0')}30`, min: h * 60 + 30 }));
// A run more than 20 minutes after its slot is a late start (GitHub's queue,
// a late starter): it does nothing, so readings are never published as an
// hour's that were read much later.
export const LATE_MINUTES = 20;
// Never within 15 minutes before a full update starts, so the two never meet.
export const FULL_GAP_MINUTES = 15;

const hhmm = key => `${key.slice(0, 2)}:${key.slice(2)}`;

// Whether a light refresh should run at `now`. `archived(run)` says whether
// a full update is in the archive (src/runs.mjs isArchived on the checkout).
// `slots` and `full` are the light and full update slots (for the tests).
export function shouldRun(now, { archived, slots = LIGHT_SLOTS, full: fullSlots = SLOTS }) {
  const mins = mdMinutes(now), day = mdDate(now);
  const slot = slots.find(s => mins - s.min >= 0 && mins - s.min <= LATE_MINUTES);
  if (!slot) return { go: false, reason: `${fmtTime(now)} is not within ${LATE_MINUTES} minutes after a light refresh slot (5:30 am to 6:30 pm, not 12:30 pm).` };
  const full = fullSlots.find(s => s.min - mins >= 0 && s.min - mins <= FULL_GAP_MINUTES);
  if (full) return { go: false, reason: `the full update at ${fmtTime(mdAt(day, full.min))} starts within ${FULL_GAP_MINUTES} minutes.` };
  const due = slotFor(now);
  if (!archived(due)) return { go: false, reason: `the full update ${due.id} is due and not yet in the archive; the light refresh waits for it.` };
  return { go: true, day, key: slot.key, slot: hhmm(slot.key), label: fmtTime(mdAt(day, slot.min)), base_due: due.id };
}

// Only the measured readings and the warnings: CO-OPS latest values, NDBC's
// .txt and .ocean files, USGS and the active alerts. Not the month of water
// temperatures, the tide predictions or the zone forecasts, which change only
// with a full update. Sorted by source, warnings first, so one slow source
// holds up as few of the others' requests as possible.
const ORDER = ['nws:alerts', 'coops:', 'ndbc:', 'ndbc-ocean:', 'usgs:'];
export const isLiveKey = key => key === 'nws:alerts'
  || (key.startsWith('coops:') && !/:(water_temperature_month|hilo|curve)$/.test(key))
  || key.startsWith('ndbc:') || key.startsWith('ndbc-ocean:') || key.startsWith('usgs:');
export function livePlan(config, now) {
  const rank = key => ORDER.findIndex(p => key === p || (p.endsWith(':') && key.startsWith(p)));
  return plan(config, now).filter(r => isLiveKey(r.key)).map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.key) - rank(b.r.key) || a.i - b.i).map(x => x.r);
}

// The light file's path for a group: its files.report with "latest" made
// "live" (data/latest-va.json is data/live-va.json).
export const liveFileOf = reportRel => reportRel.replace(/latest(?=[^/]*$)/, 'live');

const newest = (...ts) => ts.filter(Boolean).sort().at(-1) || null;

// The light file for one group, from the sources' answers. A pure function,
// like the report's build(): the same answers always give the same file.
// `base` is the full update's report it sits on (latest*.json); `previous`
// the light file already live, used only when it sits on the same update.
export function buildLive({ raw, config, now, base, previous = null, slot, label, group = 'md' }) {
  const baseRun = base?.run?.id || null;
  const prev = previous && previous.format === FORMAT && previous.base_run === baseRun ? previous : null;
  // A failed reading's last good time: the stale reading's own (judge gives
  // it), else the newest good time already known from the light file live
  // now or the full update. Never one made up.
  const known = key => newest(prev?.last_good?.[key], base?.last_good?.[key]);
  const lastGood = {};
  const health = {};
  const mark = (name, ok, why) => {
    const h = health[name] ||= { ok: 0, failed: 0, notes: [] };
    if (ok) h.ok++; else { h.failed++; if (why && h.notes.length < 6) h.notes.push(why); }
  };

  // The warnings, exactly as the report gives them, and those already over
  // at the time they were read dropped.
  const al = P.nwsAlerts(raw['nws:alerts']);
  mark('National Weather Service', !al.error, al.error && `alerts: ${al.error}`);
  const alerts = al.error ? null : al.alerts.filter(a => !P.alertOver(a, now)).map(a => ({
    event: a.event, headline: a.headline, severity: a.severity,
    area: a.area, zones: a.zones, ends: a.ends, expires: a.expires, until: a.until, sent: a.sent,
    ids: a.ids, messageType: a.messageType, refs: a.refs,
    regions: config.regions.filter(r => r.zones.some(z => a.zones.includes(z))).map(r => r.id),
    link: zonePage(config.regions.find(r => r.zones.some(z => a.zones.includes(z)))?.zones.find(z => a.zones.includes(z)) || config.regions[0].forecast_zone),
  }));

  // Each station once, even when two parts of the Bay list it.
  const stations = {};
  const seen = new Map();
  for (const r of config.regions) for (const s of r.stations) if (!seen.has(s.id)) seen.set(s.id, s);
  for (const s of seen.values()) {
    const got = stationReadings(s, raw);
    const readings = {};
    for (const [kind, v] of Object.entries(got)) {
      const key = `${s.id}:${kind}`;
      const j = judge(v, { kind, now, config, lastGood: known(key) });
      // Optional buoys (pulled for winter) are not a source failure, as in the report.
      if (!s.optional) mark(s.source === 'coops' ? 'NOAA tides and currents' : 'NOAA buoys (NDBC)', j.ok, !j.ok && `${s.name} ${kind.replace('_', ' ')}: ${j.why}`);
      if (j.ok) {
        lastGood[key] = v.at.toISOString();
        readings[kind] = { ok: true, ...v, at: v.at.toISOString() };
      } else {
        if (j.last_good) lastGood[key] = j.last_good;
        readings[kind] = { ok: false, why: j.why, last_good: j.last_good, text: W.notReporting(j.last_good) };
      }
    }
    stations[s.id] = { readings };
  }

  // River flow, the report's shape, each gauge once.
  const usgsPage = id => `https://waterdata.usgs.gov/monitoring-location/${id.replace('USGS-', '')}/`;
  const rivers = {};
  for (const r of config.regions) for (const rv of r.rivers || (r.river ? [r.river] : [])) {
    if (rivers[rv.id]) continue;
    const v = P.usgsLatest(raw[`usgs:${rv.id}`]);
    const j = judge(v, { kind: 'river', now, config, lastGood: known(rv.id) });
    mark('U.S. Geological Survey', j.ok, !j.ok && `${rv.name}: ${j.why}`);
    if (j.ok) lastGood[rv.id] = v.at.toISOString(); else if (j.last_good) lastGood[rv.id] = j.last_good;
    rivers[rv.id] = j.ok ? { ok: true, name: rv.name, link: usgsPage(rv.id), ...v, at: v.at.toISOString(), text: W.river(v, rv.name) }
      : { ok: false, name: rv.name, link: usgsPage(rv.id), why: j.why, text: `${rv.name}: ${W.notReporting(j.last_good)}` };
  }

  // Agreement between nearby sources, as in the report: shown, not hidden.
  for (const pair of config.agree || []) {
    const a = stations[pair.a]?.readings[pair.what], b = stations[pair.b]?.readings[pair.what];
    if (a?.ok && b?.ok) {
      const diff = Math.abs(a.value - b.value);
      if (diff > pair.max_diff) {
        const t = `${diff.toFixed(1)} ${pair.unit}`;
        a.disagrees = W.disagree(seen.get(pair.b).name, t);
        b.disagrees = W.disagree(seen.get(pair.a).name, t);
      }
    }
  }

  return {
    format: FORMAT,
    group,
    base_run: baseRun,
    slot, label,
    checked_at: mdStamp(now),
    alerts, alerts_error: al.error || null,
    stations, rivers,
    health: Object.entries(health).map(([name, h]) => ({ name, ok: h.ok, failed: h.failed, notes: h.notes })),
    // The good time of every reading, for the next light file's "not
    // reporting since" (the report keeps the same list).
    last_good: lastGood,
  };
}

// NDBC's files hold 45 days; the history keeps the two header lines and the
// newest day of rows (the rows are newest first), the same 144 rows
// (24 x 6, one each 10 minutes) the readings are taken from, so the history
// gives back every reading the light file showed. The spec's 12 rows (2
// hours) dropped wave readings older than that, which still count as fresh
// for 3 hours. Every other answer is whole.
export const NDBC_ROWS = 24 * 6;
export function trimNdbc(body) {
  if (typeof body !== 'string') return body;
  const lines = body.split('\n').filter(Boolean);
  return lines.slice(0, 2 + NDBC_ROWS).join('\n') + '\n';
}
export function trimRaw(raw) {
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, (k.startsWith('ndbc:') || k.startsWith('ndbc-ocean:')) && v?.body != null ? { ...v, body: trimNdbc(v.body) } : v]));
}

// One run's history record: each group's trimmed answers and its light file.
export function historyRecord({ day, slot, checkedAt, groups }) {
  return { format: 'nvr-light-run/1', day, slot, checked_at: checkedAt, groups: Object.fromEntries(Object.entries(groups).map(([g, x]) => [g, { raw: trimRaw(x.raw), live: x.live }])) };
}

// Fetching with a time limit for the whole group, on top of each request's
// own: the job has 4 minutes in all, and a slow source must not use them up.
// After the limit every request still to go fails at once, and is shown as
// not reporting: the request under way is stopped, and no try is waited for
// or made (the fetch's `deadline`, passed on to fetchAll).
export function limitedFetch(fetchImpl, ms) {
  const deadline = AbortSignal.timeout(ms);
  const f = (url, opts = {}) => {
    if (deadline.aborted) return Promise.reject(new Error('not fetched within the light refresh\u2019s time limit'));
    return fetchImpl(url, { ...opts, signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline });
  };
  f.deadline = deadline;
  return f;
}

// The whole build for every public group. Writes nothing unless it can
// write every file: a failed build leaves the site folder as it came.
// Returns { ok, reason?, files?, record? }.
// `fetchFor(i, groupId)`, when given, is the fetch for the i-th group with a
// base report (the replay's own set for each group).
export async function buildSite({ root = ROOT, site, now = () => new Date(), slot, day, fetchImpl = fetch, fetchFor = null, tries = 2, timeoutMs = 8000, limitMs = 90000, history = null, log = () => {} }) {
  const groups = listGroups(root).filter(g => g.public === true).map(g => loadGroup(root, g.id));
  const bases = [];
  for (const { group, config } of groups) {
    const rel = group.files?.report;
    const file = rel && path.join(site, rel);
    if (!file || !fs.existsSync(file)) { log(`${group.id}: no base report (${rel}) in the site; no light file for it.`); continue; }
    const base = JSON.parse(fs.readFileSync(file, 'utf8'));
    const liveRel = liveFileOf(rel);
    const prevFile = path.join(site, liveRel);
    const previous = fs.existsSync(prevFile) ? JSON.parse(fs.readFileSync(prevFile, 'utf8')) : null;
    bases.push({ group, config, base, liveRel, previous });
  }
  if (!bases.length) return { ok: false, reason: 'the site has no base report for any public group' };
  const ids = [...new Set(bases.map(b => b.base?.run?.id || null))];
  if (ids.length !== 1 || !ids[0]) return { ok: false, reason: `the base site's reports name different updates or none (${bases.map(b => `${b.group.id}: ${b.base?.run?.id || 'none'}`).join(', ')})` };
  const started = now();
  const label = fmtTime(mdAt(day, Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3))));
  const raws = await Promise.all(bases.map((b, i) => { const f = limitedFetch(fetchFor ? fetchFor(i, b.group.id) : fetchImpl, limitMs); return fetchAll(livePlan(b.config, started), { tries, timeoutMs, fetchImpl: f, deadline: f.deadline }); }));
  const answered = raws.reduce((n, raw) => n + Object.values(raw).filter(r => r.status === 200).length, 0);
  if (!answered) return { ok: false, reason: 'every request of every group failed' };
  // When the sources were read: the end of fetching, so a warning that ended
  // while the requests were going out is not shown as in force.
  const checked = now();
  const out = {};
  bases.forEach((b, i) => {
    out[b.group.id] = { raw: raws[i], file: b.liveRel, live: buildLive({ raw: raws[i], config: b.config, now: checked, base: b.base, previous: b.previous, slot, label, group: b.group.id }) };
  });
  for (const x of Object.values(out)) {
    const f = path.join(site, x.file);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(x.live));
  }
  const record = historyRecord({ day, slot, checkedAt: mdStamp(checked), groups: out });
  let historyFile = null;
  if (history) {
    historyFile = path.join(history, day, `${slot.replace(':', '')}.json.gz`);
    fs.mkdirSync(path.dirname(historyFile), { recursive: true });
    fs.writeFileSync(historyFile, zlib.gzipSync(JSON.stringify(record)));
  }
  return { ok: true, files: Object.values(out).map(x => x.file), out, record, historyFile, base_run: ids[0] };
}

// Recorded answers as a fetch for each group, by address: anything not
// recorded is a 404. For trying the build without the network. Returns
// `(i) => fetch` for buildSite's fetchFor: one set answers every group; with
// a list, the i-th group (in the public groups' order) is answered only from
// the i-th set, so an address two groups share (a buoy both read) gives each
// group its own recorded answer, never the other group's.
export function replayFetch(file) {
  const buf = fs.readFileSync(file);
  const data = JSON.parse(file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf);
  const fetches = (Array.isArray(data) ? data : [data]).map(raw => {
    const byUrl = new Map();
    for (const r of Object.values(raw || {})) if (r?.url) byUrl.set(r.url, r);
    return async url => {
      const r = byUrl.get(url);
      if (!r) return new Response('not recorded', { status: 404 });
      if (!r.status) throw new Error(r.error || 'failed');
      return new Response(r.body ?? '', { status: r.status });
    };
  });
  const none = async () => new Response('not recorded', { status: 404 });
  return i => (fetches.length === 1 ? fetches[0] : fetches[i] || none);
}

function tellJob(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const now = arg('--now') ? new Date(arg('--now')) : new Date();
  if (Number.isNaN(now.getTime())) { console.error('--now is not a readable time.'); process.exit(2); }
  if (process.argv.includes('--should-run')) {
    const r = shouldRun(now, { archived: run => isArchived(ROOT, run) });
    console.log(r.go ? `Light refresh for ${r.day} ${r.label}, on the full update ${r.base_due}.` : `No light refresh now: ${r.reason}`);
    tellJob(r.go ? { go: 'true', slot: r.slot, key: r.key, day: r.day, label: r.label } : { go: 'false' });
  } else if (process.argv.includes('--build')) {
    const site = arg('--site');
    if (!site || !fs.existsSync(site)) { console.error('--build needs --site, the downloaded live site.'); process.exit(2); }
    const day = arg('--day') || mdDate(now);
    let slot = arg('--slot');
    if (!slot) {
      const s = [...LIGHT_SLOTS].reverse().find(x => x.min <= mdMinutes(now));
      if (!s) { console.error('No light refresh slot has started today; give --slot HH:MM.'); process.exit(2); }
      slot = hhmm(s.key);
    }
    if (!/^\d{2}:\d{2}$/.test(slot)) { console.error('--slot is HH:MM, for example 14:30.'); process.exit(2); }
    const history = arg('--history') || (process.env.RUNNER_TEMP ? path.join(process.env.RUNNER_TEMP, 'light-history') : null);
    const replay = arg('--replay') ? replayFetch(arg('--replay')) : null;
    const r = await buildSite({ site, slot, day, history, now: arg('--now') ? () => now : () => new Date(), log: m => console.log(m), ...(replay ? { fetchFor: replay, tries: 1 } : {}) });
    if (!r.ok) { console.error(`Light refresh not built, nothing published: ${r.reason}.`); process.exit(1); }
    console.log(`Light refresh ${day} ${slot} on update ${r.base_run}: wrote ${r.files.join(', ')}${r.historyFile ? ` and ${r.historyFile}` : ''}.`);
    for (const [g, x] of Object.entries(r.out)) {
      console.log(`  ${g}: warnings ${x.live.alerts ? x.live.alerts.length : `not read (${x.live.alerts_error})`}`);
      for (const h of x.live.health) console.log(`  ${g} ${h.name}: ${h.ok} reporting, ${h.failed} not${h.notes.length ? ` (${h.notes.join('; ')})` : ''}`);
    }
  } else {
    console.error('Use --should-run or --build (see the top of src/light.mjs).');
    process.exit(2);
  }
}

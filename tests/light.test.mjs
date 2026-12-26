// The light refresh (owners, 18 Dec 2026), against the answers the sources
// really gave for the 12:30 pm update on 18 Dec 2026 (Maryland's and
// Virginia's, archive/2026/12/18/.../runs/1230/raw.json.gz), replayed: nothing
// is fetched from the network here.
//
// The owners asked for these by name: a light refresh never changes the
// ratings or the update id; a failed refresh leaves the page untouched;
// expired warnings drop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { FORMAT, LIGHT_SLOTS, shouldRun, livePlan, isLiveKey, liveFileOf, buildLive, buildSite, trimNdbc, trimRaw, historyRecord, NDBC_ROWS } from '../src/light.mjs';
import { matchesLive, carryForward, idFiles, candidates, trustedRun } from '../src/light-site.mjs';
import { daysToCollect, writeLightDay, collect, lightDayFile, githubArtifacts } from '../src/light-day.mjs';
import { build } from '../src/report.mjs';
import { plan } from '../src/sources.mjs';
import * as P from '../src/parse.mjs';
import { loadGroup, listGroups } from '../src/groups.mjs';
import { archivedRuns } from '../src/runs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, p))));
const json = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const MD_RAW = gz('archive/2026/12/18/runs/1230/raw.json.gz');
const VA_RAW = gz('archive/2026/12/18/groups/va/runs/1230/raw.json.gz');
const MD_REPORT = json('archive/2026/12/18/runs/1230/report.json');
const VA_REPORT = json('archive/2026/12/18/groups/va/runs/1230/report.json');
const MD_NOW = new Date(MD_REPORT.generated_at);
const VA_NOW = new Date(VA_REPORT.generated_at);
const md = loadGroup(ROOT, 'md').config;
const va = loadGroup(ROOT, 'va').config;
const calendar = json('season/striped-bass.json');

// A fetch that answers from recorded answers, by address; anything not
// recorded is a 404. Every address asked for is kept in `asked`.
function replay(...raws) {
  const byUrl = new Map();
  for (const raw of raws) for (const r of Object.values(raw)) byUrl.set(r.url, r);
  const f = async url => {
    f.asked.push(url);
    const r = byUrl.get(url);
    if (!r) return new Response('not recorded', { status: 404 });
    if (!r.status) throw new Error(r.error || 'failed');
    return new Response(r.body ?? '', { status: r.status });
  };
  f.asked = [];
  return f;
}
const failing = async () => { throw new Error('connection refused'); };

// A small copy of the live site: the page's own code and both groups' update
// files, all naming the 12:30 pm update.
function baseSite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'light-site-'));
  fs.cpSync(path.join(ROOT, 'site'), dir, { recursive: true, filter: s => !/\.(pmtiles|png)$/.test(s) });
  const w = (rel, data) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof data === 'string' ? data : JSON.stringify(data)); };
  w('data/latest.json', MD_REPORT);
  w('data/latest-va.json', VA_REPORT);
  w('map/ratings/index.json', { format: 'nvr-hot-map-index/1', run: MD_REPORT.run, species: [] });
  w('map/ratings/striped-bass.json', { species: 'striped-bass', run: MD_REPORT.run, spots: [{ id: 'a', peak: 61 }] });
  w('map/rules/striped-bass.json', { species: 'striped-bass' });
  w('map/fc/meta.json', { run: MD_REPORT.run.id, layers: {} });
  w('map/ratings/va/index.json', { format: 'nvr-hot-map-index/1', run: VA_REPORT.run, species: [] });
  w('map/fc-va/meta.json', { run: VA_REPORT.run.id, layers: {} });
  for (const f of fs.readdirSync(dir)) if (/^live/.test(f)) fs.rmSync(path.join(dir, f));
  for (const f of fs.readdirSync(path.join(dir, 'data'))) if (/^live/.test(f)) fs.rmSync(path.join(dir, 'data', f));
  return dir;
}
const snapshot = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).filter(f => fs.statSync(path.join(dir, f)).isFile()).sort().map(f => [f.split(path.sep).join('/'), fs.readFileSync(path.join(dir, f))]));
const isLive = rel => /^data\/live(-[a-z]+)?\.json$/.test(rel);

test('the light file\u2019s path is the group\u2019s report with "latest" made "live"', () => {
  assert.equal(liveFileOf('data/latest.json'), 'data/live.json');
  assert.equal(liveFileOf('data/latest-va.json'), 'data/live-va.json');
  for (const g of listGroups(ROOT).filter(x => x.public === true)) assert.match(liveFileOf(g.files.report), /^data\/live(-[a-z]+)?\.json$/);
});

test('only the measured readings and the warnings are fetched: no forecasts, predictions or month of temperatures', () => {
  for (const config of [md, va]) {
    const all = plan(config, MD_NOW), live = livePlan(config, MD_NOW);
    assert.ok(live.length > 0 && live.length < all.length);
    assert.equal(live[0].key, 'nws:alerts', 'the warnings first');
    for (const r of live) {
      assert.ok(isLiveKey(r.key), r.key);
      assert.doesNotMatch(r.key, /water_temperature_month|hilo|curve|nws:forecast/);
      if (r.key.startsWith('coops:')) assert.match(r.url, /date=latest/);
    }
    // Every measured request of the full update is there.
    const want = all.filter(r => !/:(water_temperature_month|hilo|curve)$|^nws:forecast:/.test(r.key)).map(r => r.key).sort();
    assert.deepEqual(live.map(r => r.key).sort(), want);
  }
});

test('the light file\u2019s readings, rivers and warnings are the report\u2019s, judged by the same code', () => {
  for (const [config, raw, report, now, group] of [[md, MD_RAW, MD_REPORT, MD_NOW, 'md'], [va, VA_RAW, VA_REPORT, VA_NOW, 'va']]) {
    // The report built again from the same answers (archived reports drop the month series).
    const fresh = build({ raw: structuredClone(raw), config, calendar, now, previous: { last_good: report.last_good }, byAgency: group !== 'md' });
    const live = buildLive({ raw: structuredClone(raw), config, now, base: { run: report.run, last_good: report.last_good }, slot: '12:30', label: '12:30 pm', group });
    assert.deepEqual(live.alerts, fresh.alerts);
    assert.equal(live.alerts_error, fresh.alerts_error);
    let n = 0;
    for (const r of fresh.regions) for (const s of r.stations) {
      const want = structuredClone(s.readings);
      for (const v of Object.values(want)) { delete v.series; delete v.week_ago; delete v.month_ago; }
      assert.deepEqual(live.stations[s.id].readings, want, s.id);
      n++;
      for (const v of Object.values(live.stations[s.id].readings)) assert.ok(!('series' in v) && !('week_ago' in v) && !('month_ago' in v));
    }
    assert.ok(n > 5);
    for (const r of fresh.regions) for (const rv of r.rivers || (r.river ? [r.river] : [])) {
      const id = (config.regions.find(c => c.id === r.id).rivers || [config.regions.find(c => c.id === r.id).river]).find(x => x.name === rv.name).id;
      assert.deepEqual(live.rivers[id], rv, id);
    }
    // Health: the same sources, in the report's shape, without the tide predictions and forecasts.
    for (const h of live.health) assert.deepEqual(Object.keys(h), ['name', 'ok', 'failed', 'notes']);
    assert.deepEqual(new Set(live.health.map(h => h.name)), new Set(fresh.health.map(h => h.name).filter(n => live.health.some(x => x.name === n))));
    // and for each, the same count not reporting (on 18 Dec every failure
    // was a measured reading). The buoys and gauges are read in full, so
    // their reporting counts match too; the Weather Service's is the
    // warnings alone and the tides' leaves out the predictions, which the
    // light refresh does not read.
    assert.ok(live.health.length >= 3, `${live.health.length} sources`);
    for (const h of live.health) {
      const f = fresh.health.find(x => x.name === h.name);
      assert.ok(f, h.name);
      assert.equal(h.failed, f.failed, h.name);
      if (h.name === 'National Weather Service') assert.equal(h.ok, 1, h.name);
      else if (h.name === 'NOAA tides and currents') assert.ok(h.ok > 0 && h.ok < f.ok, h.name);
      else assert.equal(h.ok, f.ok, h.name);
    }
    assert.equal(live.format, FORMAT);
    assert.equal(live.base_run, '2026-12-18T12:30');
    assert.ok(!('run' in live), 'the light file never uses "run"');
  }
});

test('the agreement pairs apply as in the report', () => {
  const raw = structuredClone(MD_RAW);
  const pair = md.agree.find(p => p.what === 'air_pressure');
  // Push one station's pressure 10 mb away from its pair's, in the recorded answer.
  const k = `coops:${pair.a}:air_pressure`;
  const body = JSON.parse(raw[k].body);
  for (const row of body.data) row.v = String(Number(row.v) + 10);
  raw[k].body = JSON.stringify(body);
  const live = buildLive({ raw, config: md, now: MD_NOW, base: MD_REPORT, slot: '12:30', label: '12:30 pm' });
  const fresh = build({ raw: structuredClone(raw), config: md, calendar, now: MD_NOW, previous: { last_good: MD_REPORT.last_good } });
  const want = fresh.regions.flatMap(r => r.stations).find(s => s.id === pair.a).readings.air_pressure.disagrees;
  assert.ok(want);
  assert.equal(live.stations[pair.a].readings.air_pressure.disagrees, want);
  assert.ok(live.stations[pair.b].readings.air_pressure.disagrees);
});

test('A light refresh never changes the ratings or the update id', async () => {
  const dir = baseSite();
  const before = snapshot(dir);
  const fetchImpl = replay(MD_RAW, VA_RAW);
  const hist = fs.mkdtempSync(path.join(os.tmpdir(), 'light-hist-'));
  const r = await buildSite({ site: dir, slot: '14:30', day: '2026-12-18', now: () => new Date('2026-12-18T19:31:00Z'), fetchImpl, tries: 1, history: hist });
  assert.ok(r.ok, r.reason);
  const after = snapshot(dir);
  // Every file but data/live*.json is byte for byte as it was.
  for (const [rel, b] of Object.entries(before)) assert.ok(after[rel] && after[rel].equals(b), `${rel} unchanged`);
  const added = Object.keys(after).filter(rel => !before[rel]).sort();
  assert.deepEqual(added, ['data/live-va.json', 'data/live.json']);
  assert.ok(added.every(isLive));
  // The update id is the full update's, in latest.json and in the ratings.
  assert.deepEqual(JSON.parse(after['data/latest.json']).run, MD_REPORT.run);
  assert.deepEqual(JSON.parse(after['map/ratings/index.json']).run, MD_REPORT.run);
  for (const f of added) {
    const live = JSON.parse(after[f]);
    assert.ok(!('run' in live), `${f} has no "run"`);
    assert.equal(live.base_run, MD_REPORT.run.id);
    assert.equal(live.slot, '14:30');
    assert.equal(live.label, '2:30 pm');
    assert.equal(live.checked_at, '2026-12-18T14:31:00-05:00');
    assert.equal(live.format, FORMAT);
  }
  assert.equal(JSON.parse(after['data/live.json']).group, 'md');
  assert.equal(JSON.parse(after['data/live-va.json']).group, 'va');
  // Only the measured readings and warnings were asked for.
  for (const u of fetchImpl.asked) assert.doesNotMatch(u, /predictions|interval=h|\/zones\/forecast\//, u);
  // The run's history: each group's trimmed answers and its light file.
  const rec = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(hist, '2026-12-18', '1430.json.gz'))));
  assert.equal(rec.format, 'nvr-light-run/1');
  assert.equal(rec.slot, '14:30');
  assert.deepEqual(Object.keys(rec.groups), ['md', 'va']);
  assert.deepEqual(rec.groups.md.live, JSON.parse(after['data/live.json']));
  for (const g of Object.values(rec.groups)) for (const [k, v] of Object.entries(g.raw)) {
    assert.ok(isLiveKey(k), k);
    if (/^ndbc/.test(k) && v.body) assert.ok(v.body.split('\n').filter(Boolean).length <= 2 + NDBC_ROWS, k);
  }
});

test('the build reads the readings again: a newer answer replaces the update\u2019s, with its own time', async () => {
  const raw = structuredClone(MD_RAW);
  const st = md.regions[0].stations.find(s => s.source === 'coops' && s.products.includes('water_temperature'));
  const k = `coops:${st.id}:water_temperature`;
  const body = JSON.parse(raw[k].body);
  const was = Number(body.data.at(-1).v);
  body.data = [{ t: '2026-12-18 19:24', v: String(was + 0.4), f: '0,0,0' }];
  raw[k].body = JSON.stringify(body);
  const live = buildLive({ raw, config: md, now: new Date('2026-12-18T19:31:00Z'), base: MD_REPORT, slot: '14:30', label: '2:30 pm' });
  // (This station differed from Baltimore that day; the pair's note is checked on its own above.)
  const { disagrees, ...got } = live.stations[st.id].readings.water_temperature;
  assert.deepEqual(got, { ok: true, at: '2026-12-18T19:24:00.000Z', value: was + 0.4, unit: '°F', flagged: false });
  assert.equal(MD_REPORT.regions.flatMap(r => r.stations).find(s => s.id === st.id).readings.water_temperature.value, was, 'the update had the older one');
});

test('the time limit for the fetches is a real limit: once it passes, no request waits to try again', async () => {
  // Every source hangs until it is stopped. Before the fix each batch of 4
  // still waited 3 seconds between its two tries after the limit (about 40
  // seconds for Maryland's requests with a 1-second limit).
  const hanging = (url, { signal } = {}) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason), { once: true }));
  // (A real request holds the process open; these stand-ins need a timer.)
  const hold = setInterval(() => {}, 1000);
  const dir = baseSite();
  const before = snapshot(dir);
  const t0 = Date.now();
  const r = await buildSite({ site: dir, slot: '14:30', day: '2026-12-18', now: () => new Date('2026-12-18T19:31:00Z'), fetchImpl: hanging, tries: 2, timeoutMs: 8000, limitMs: 300 }).finally(() => clearInterval(hold));
  const took = Date.now() - t0;
  assert.equal(r.ok, false);
  assert.match(r.reason, /every request of every group failed/);
  assert.ok(took < 2500, `took ${took} ms with a 300 ms limit`);
  assert.deepEqual(snapshot(dir), before, 'nothing written');
  // Answers that came before the limit are kept; the rest fail at once.
  const { fetchAll } = await import('../src/sources.mjs');
  let n = 0;
  const some = (url, opts) => (n++ < 4 ? Promise.resolve(new Response('x', { status: 200 })) : Promise.reject(new Error('refused')));
  const deadline = AbortSignal.timeout(200);
  const reqs = Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, url: `https://example.invalid/${i}` }));
  const t1 = Date.now();
  const out = await fetchAll(reqs, { tries: 2, timeoutMs: 8000, fetchImpl: some, deadline });
  assert.ok(Date.now() - t1 < 1500, `${Date.now() - t1} ms`);
  assert.equal(Object.values(out).filter(o => o.status === 200).length, 4);
  assert.equal(Object.keys(out).length, 40, 'every request is answered or shown as failed');
});

test('A failed refresh leaves the page untouched: every source failing writes no light file and exits non-zero', async () => {
  const dir = baseSite();
  const before = snapshot(dir);
  const hist = fs.mkdtempSync(path.join(os.tmpdir(), 'light-hist-'));
  const r = await buildSite({ site: dir, slot: '14:30', day: '2026-12-18', now: () => new Date('2026-12-18T19:31:00Z'), fetchImpl: failing, tries: 1, history: hist });
  assert.equal(r.ok, false);
  assert.match(r.reason, /every request of every group failed/);
  assert.deepEqual(snapshot(dir), before, 'nothing written');
  assert.deepEqual(fs.readdirSync(hist), [], 'no history either');
  // The same from the command line, which the job runs: a non-zero exit.
  const empty = path.join(hist, 'nothing.json');
  fs.writeFileSync(empty, '{}');
  const p = spawnSync(process.execPath, [path.join(ROOT, 'src/light.mjs'), '--build', '--site', dir, '--slot', '14:30', '--day', '2026-12-18', '--now', '2026-12-18T19:31:00Z', '--replay', empty, '--history', hist], { encoding: 'utf8' });
  assert.notEqual(p.status, 0, p.stdout + p.stderr);
  assert.match(p.stderr, /nothing published/);
  assert.deepEqual(snapshot(dir), before);
});

test('the command line builds from recorded answers (--replay), as the job does from the sources', () => {
  const dir = baseSite();
  const hist = fs.mkdtempSync(path.join(os.tmpdir(), 'light-hist-'));
  const rec = path.join(hist, 'raw.json');
  fs.writeFileSync(rec, JSON.stringify([MD_RAW, VA_RAW]));
  const p = spawnSync(process.execPath, [path.join(ROOT, 'src/light.mjs'), '--build', '--site', dir, '--slot', '14:30', '--day', '2026-12-18', '--now', '2026-12-18T19:31:00Z', '--replay', rec, '--history', hist], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'data/live.json')) && fs.existsSync(path.join(hist, '2026-12-18/1430.json.gz')));
  // Each group is answered from its own recording, also for an address both
  // groups read (a buoy): the same as building each from its own answers.
  const shared = Object.values(MD_RAW).filter(r => Object.values(VA_RAW).some(v => v.url === r.url && v.body !== r.body));
  assert.ok(shared.length, 'the two recordings share an address with different answers');
  const own = baseSite();
  const fetches = [replay(MD_RAW), replay(VA_RAW)];
  return buildSite({ site: own, slot: '14:30', day: '2026-12-18', now: () => new Date('2026-12-18T19:31:00Z'), fetchFor: i => fetches[i], tries: 1 }).then(r => {
    assert.ok(r.ok, r.reason);
    for (const f of ['data/live.json', 'data/live-va.json']) {
      const cli = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), want = JSON.parse(fs.readFileSync(path.join(own, f), 'utf8'));
      assert.deepEqual(cli.stations, want.stations, `${f}: its own group's answers`);
    }
  });
});

test('a base site whose groups name different updates is refused, and nothing is written', async () => {
  const dir = baseSite();
  const va2 = { ...VA_REPORT, run: { ...VA_REPORT.run, id: '2026-12-18T04:30' } };
  fs.writeFileSync(path.join(dir, 'data/latest-va.json'), JSON.stringify(va2));
  const before = snapshot(dir);
  const fetchImpl = replay(MD_RAW, VA_RAW);
  const r = await buildSite({ site: dir, slot: '14:30', day: '2026-12-18', now: () => new Date('2026-12-18T19:31:00Z'), fetchImpl, tries: 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /different updates/);
  assert.deepEqual(fetchImpl.asked, [], 'nothing fetched');
  assert.deepEqual(snapshot(dir), before);
});

test('one source down: its readings say "not reporting since" a real last good time, the rest are fresh', async () => {
  // The Weather Service down: no warnings (null, with why), the readings still published.
  const raw = structuredClone(MD_RAW);
  raw['nws:alerts'] = { ...raw['nws:alerts'], status: 503, body: 'busy' };
  const live = buildLive({ raw, config: md, now: MD_NOW, base: MD_REPORT, slot: '12:30', label: '12:30 pm' });
  assert.equal(live.alerts, null);
  assert.equal(live.alerts_error, 'answered 503');
  assert.ok(live.health.find(h => h.name === 'National Weather Service').failed === 1);
});

test('last good: the stale reading\u2019s own time, else the newest from the light file live now (same update), else the update\u2019s', () => {
  const st = md.regions[0].stations.find(s => s.source === 'coops' && s.products.includes('wind'));
  const key = `${st.id}:wind`;
  const raw = structuredClone(MD_RAW);
  raw[`coops:${st.id}:wind`] = { ...raw[`coops:${st.id}:wind`], status: 0, body: undefined, error: 'timed out' };
  const now = new Date('2026-12-18T19:31:00Z');
  const base = { run: MD_REPORT.run, last_good: { [key]: '2026-12-18T17:24:00.000Z' } };
  // No light file yet: the update's time.
  let live = buildLive({ raw, config: md, now, base, slot: '14:30', label: '2:30 pm' });
  assert.equal(live.stations[st.id].readings.wind.last_good, '2026-12-18T17:24:00.000Z');
  assert.match(live.stations[st.id].readings.wind.text, /^not reporting since Fri 18 Dec, 12:24 pm$/);
  assert.equal(live.last_good[key], '2026-12-18T17:24:00.000Z');
  // The light file live now, on the same update, knew a newer one.
  const previous = { format: FORMAT, base_run: MD_REPORT.run.id, last_good: { [key]: '2026-12-18T18:30:00.000Z' } };
  live = buildLive({ raw, config: md, now, base, previous, slot: '14:30', label: '2:30 pm' });
  assert.equal(live.stations[st.id].readings.wind.last_good, '2026-12-18T18:30:00.000Z');
  // A light file on another update is not used.
  live = buildLive({ raw, config: md, now, base, previous: { ...previous, base_run: '2026-12-18T04:30' }, slot: '14:30', label: '2:30 pm' });
  assert.equal(live.stations[st.id].readings.wind.last_good, '2026-12-18T17:24:00.000Z');
  // Nothing known: plain "not reporting", never a time made up.
  live = buildLive({ raw, config: md, now, base: { run: MD_REPORT.run, last_good: {} }, slot: '14:30', label: '2:30 pm' });
  assert.equal(live.stations[st.id].readings.wind.last_good, null);
  assert.equal(live.stations[st.id].readings.wind.text, 'not reporting');
  // A stale reading: its own time, whatever is known.
  const stale = new Date('2026-12-18T12:00:00Z');
  const r2 = structuredClone(MD_RAW);
  const body = JSON.parse(r2[`coops:${st.id}:wind`].body);
  body.data = [{ ...body.data.at(-1), t: '2026-12-18 12:00' }];
  r2[`coops:${st.id}:wind`].body = JSON.stringify(body);
  live = buildLive({ raw: r2, config: md, now, base, previous, slot: '14:30', label: '2:30 pm' });
  assert.equal(live.stations[st.id].readings.wind.ok, false);
  assert.equal(live.stations[st.id].readings.wind.last_good, stale.toISOString());
});

test('Expired warnings drop: a warning whose end (or expiry, with no end) is before checked_at is not in the light file', () => {
  // The two Small Craft Advisories of 18 Dec 2026: one ending 11 pm, one 3 am.
  const at = iso => buildLive({ raw: structuredClone(MD_RAW), config: md, now: new Date(iso), base: MD_REPORT, slot: '18:30', label: '6:30 pm' });
  const all = at('2026-12-18T22:31:00-05:00').alerts;
  assert.equal(all.length, 2);
  const later = at('2026-12-18T23:31:00-05:00');
  assert.deepEqual(later.alerts.map(a => a.ends), ['2026-12-19T03:00:00-05:00']);
  assert.ok(later.alerts.every(a => !P.alertOver(a, new Date(later.checked_at))));
  assert.deepEqual(at('2026-12-19T03:00:00-05:00').alerts, []);
  // With no end, the expiry decides.
  const raw = structuredClone(MD_RAW);
  const body = JSON.parse(raw['nws:alerts'].body);
  for (const f of body.features) f.properties.ends = null;
  raw['nws:alerts'].body = JSON.stringify(body);
  const noEnd = buildLive({ raw, config: md, now: new Date('2026-12-18T18:16:00-05:00'), base: MD_REPORT, slot: '18:30', label: '6:30 pm' });
  assert.deepEqual(noEnd.alerts, [], 'both expired 6:15 pm');
});

test('--should-run: the slots, the late rule, the gap before a full update and the update not yet archived', () => {
  const yes = () => true;
  const at = (iso, archived = yes, opts) => shouldRun(new Date(iso), { archived, ...opts });
  assert.equal(LIGHT_SLOTS.length, 13);
  assert.deepEqual(LIGHT_SLOTS.map(s => s.key), ['0530', '0630', '0730', '0830', '0930', '1030', '1130', '1330', '1430', '1530', '1630', '1730', '1830']);
  // Winter (EST, UTC-5).
  assert.deepEqual(at('2026-12-18T19:31:00Z'), { go: true, day: '2026-12-18', key: '1430', slot: '14:30', label: '2:30 pm', base_due: '2026-12-18T12:30' });
  assert.equal(at('2026-12-18T10:30:00Z').slot, '05:30', 'the first, 5:30 am');
  assert.equal(at('2026-12-18T23:50:00Z').slot, '18:30', 'the last, 6:30 pm, 20 minutes late');
  assert.equal(at('2026-12-18T10:29:00Z').go, false, 'a minute early');
  assert.equal(at('2026-12-18T19:51:00Z').go, false, '21 minutes late');
  assert.match(at('2026-12-18T19:51:00Z').reason, /not within 20 minutes/);
  for (const t of ['2026-12-18T17:31:00Z', '2026-12-18T17:45:00Z']) assert.equal(at(t).go, false, 'no 12:30 pm light refresh');
  assert.equal(at('2026-12-19T00:31:00Z').go, false, '7:31 pm');
  assert.equal(at('2026-12-18T09:31:00Z').go, false, '4:31 am');
  assert.equal(at('2026-12-18T16:31:00Z').slot, '11:30', '11:30 am, an hour before the 12:30 pm update');
  // Summer (EDT, UTC-4).
  assert.equal(at('2027-06-01T18:31:00Z').slot, '14:30');
  // The full update due now not yet in the archive: wait for it.
  const notYet = at('2026-12-18T19:31:00Z', run => run.id !== '2026-12-18T12:30');
  assert.equal(notYet.go, false);
  assert.match(notYet.reason, /2026-12-18T12:30 is due and not yet in the archive/);
  // A full update starting within 15 minutes (a light slot at 4:20 am, made up for the test).
  const close = at('2026-12-18T09:20:00Z', yes, { slots: [{ key: '0420', min: 4 * 60 + 20 }] });
  assert.equal(close.go, false);
  assert.match(close.reason, /4:30 am starts within 15 minutes/);
});

test('--should-run from the command line writes go and slot for the job', () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'light-out-')), 'out');
  const run = now => { fs.writeFileSync(out, ''); const p = spawnSync(process.execPath, [path.join(ROOT, 'src/light.mjs'), '--should-run', '--now', now], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out } }); assert.equal(p.status, 0, p.stderr); return Object.fromEntries(fs.readFileSync(out, 'utf8').trim().split('\n').map(l => l.split('='))); };
  // 2:31 pm on 18 Dec 2026: the 12:30 pm update is in the archive.
  assert.deepEqual(run('2026-12-18T19:31:00Z'), { go: 'true', slot: '14:30', key: '1430', day: '2026-12-18', label: '2:30 pm' });
  assert.deepEqual(run('2026-12-18T19:55:00Z'), { go: 'false' });
});

test('NDBC answers are trimmed to the two header lines and the newest day of rows; every reading is the same', () => {
  assert.equal(NDBC_ROWS, 144, 'the rows the readings are taken from (src/parse.mjs ndbcTable)');
  const k = Object.keys(MD_RAW).find(x => x.startsWith('ndbc:') && MD_RAW[x].status === 200);
  const body = MD_RAW[k].body;
  const t = trimNdbc(body);
  const lines = t.split('\n').filter(Boolean);
  assert.equal(lines.length, 2 + NDBC_ROWS);
  assert.deepEqual(lines, body.split('\n').filter(Boolean).slice(0, 2 + NDBC_ROWS));
  assert.ok(body.length > 5 * t.length, `the 45-day file is far bigger (${body.length} against ${t.length})`);
  // Every NDBC answer of both groups gives the same newest values, and the
  // light file built from the trimmed answers is the one built from the
  // whole ones (the 12-row trim lost 44042's 14:54Z waves).
  let n = 0;
  for (const raw of [MD_RAW, VA_RAW]) for (const [key, v] of Object.entries(raw)) {
    if (!/^ndbc(-ocean)?:/.test(key) || v.status !== 200) continue;
    const tb = { ...v, body: trimNdbc(v.body) };
    assert.deepEqual(P.ndbcLatest(tb), P.ndbcLatest(v), key);
    n++;
  }
  assert.ok(n > 5, `${n} NDBC answers`);
  for (const [config, raw, report, now, group] of [[md, MD_RAW, MD_REPORT, MD_NOW, 'md'], [va, VA_RAW, VA_REPORT, VA_NOW, 'va']]) {
    const args = { config, now, base: { run: report.run, last_good: report.last_good }, slot: '12:30', label: '12:30 pm', group };
    assert.deepEqual(buildLive({ ...args, raw: trimRaw(structuredClone(raw)) }), buildLive({ ...args, raw: structuredClone(raw) }), group);
  }
  // A short file stays whole; a failed answer has no body to trim.
  assert.equal(trimNdbc('#A B\n#x y\n1 2\n'), '#A B\n#x y\n1 2\n');
  const raw = trimRaw({ 'ndbc:X': { status: 0, error: 'timed out' }, 'nws:alerts': MD_RAW['nws:alerts'], [k]: MD_RAW[k] });
  assert.deepEqual(raw['ndbc:X'], { status: 0, error: 'timed out' });
  assert.equal(raw['nws:alerts'], MD_RAW['nws:alerts'], 'everything else whole');
  assert.equal(raw[k].body, t);
});

test('the history of one run is small (gzipped, Maryland and Virginia together)', () => {
  const pick = raw => Object.fromEntries(Object.entries(raw).filter(([k]) => isLiveKey(k)));
  const mdLive = buildLive({ raw: MD_RAW, config: md, now: MD_NOW, base: MD_REPORT, slot: '12:30', label: '12:30 pm' });
  const vaLive = buildLive({ raw: VA_RAW, config: va, now: VA_NOW, base: VA_REPORT, slot: '12:30', label: '12:30 pm', group: 'va' });
  const rec = historyRecord({ day: '2026-12-18', slot: '12:30', checkedAt: MD_REPORT.generated_at, groups: { md: { raw: pick(MD_RAW), live: mdLive }, va: { raw: pick(VA_RAW), live: vaLive } } });
  const size = zlib.gzipSync(JSON.stringify(rec)).length;
  console.log(`# one light run's history, gzipped: ${size} bytes; 13 a day: ${Math.round(13 * size / 1024)} KB`);
  // The owners' budget: under 1 MB a day for 13 runs.
  assert.ok(13 * size < 1024 * 1024, `${size} bytes a run`);
});

test('the day\u2019s history is written once, for finished days only, and is never taken for an update', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'light-day-'));
  const rec = (day, slot) => ({ format: 'nvr-light-run/1', day, slot, groups: {} });
  const asked = [];
  const artifacts = async day => { asked.push(day); return day === '2026-12-17' ? [] : [rec(day, '14:30'), rec(day, '05:30'), rec(day, '18:30')]; };
  // 6:44 pm: today's 6:30 pm refresh is not 15 minutes old, so today waits.
  assert.deepEqual(daysToCollect(root, new Date('2026-12-18T23:44:00Z')), ['2026-12-17', '2026-12-16']);
  assert.deepEqual(daysToCollect(root, new Date('2026-12-18T23:45:00Z')), ['2026-12-18', '2026-12-17', '2026-12-16']);
  const done = await collect({ root, now: new Date('2026-12-19T00:46:00Z'), artifacts });
  assert.deepEqual(asked, ['2026-12-18', '2026-12-17', '2026-12-16']);
  assert.deepEqual(done.map(d => [d.day, d.file]), [['2026-12-18', 'archive/2026/12/18/light.json.gz'], ['2026-12-17', null], ['2026-12-16', 'archive/2026/12/16/light.json.gz']]);
  const day = JSON.parse(zlib.gunzipSync(fs.readFileSync(lightDayFile(root, '2026-12-18'))));
  assert.equal(day.format, 'nvr-light-day/1');
  assert.equal(day.day, '2026-12-18');
  assert.deepEqual(day.runs.map(r => r.slot), ['05:30', '14:30', '18:30'], 'sorted by slot');
  // Nothing for a day already written; written with wx, so never overwritten.
  const bytes = fs.readFileSync(lightDayFile(root, '2026-12-18'));
  assert.equal(writeLightDay(root, '2026-12-18', [rec('2026-12-18', '06:30')]), null);
  assert.ok(fs.readFileSync(lightDayFile(root, '2026-12-18')).equals(bytes));
  asked.length = 0;
  const again = await collect({ root, now: new Date('2026-12-19T00:50:00Z'), artifacts });
  assert.deepEqual(asked, ['2026-12-17'], 'only the day still without a file');
  assert.deepEqual(again.map(d => d.file), [null]);
  // No runs/<HHMM>/run.json: the archive still holds no update.
  assert.deepEqual(archivedRuns(root), []);
  const files = fs.readdirSync(path.join(root, 'archive'), { recursive: true }).map(String);
  assert.ok(!files.some(f => /run\.json$|report\.json$/.test(f)), files.join(', '));
  // The writer itself refuses to overwrite, even past its own check: with
  // the file made after that check (here, the check told it is not there),
  // the write fails (flag wx) and the file stays as it was.
  const exists = fs.existsSync;
  fs.existsSync = () => false;
  try {
    assert.throws(() => writeLightDay(root, '2026-12-18', [rec('2026-12-18', '06:30')]), { code: 'EEXIST' });
  } finally { fs.existsSync = exists; }
  assert.ok(fs.readFileSync(lightDayFile(root, '2026-12-18')).equals(bytes));
});

// The live page, served by hand from a folder.
const servedFrom = dir => async url => {
  const rel = new URL(url).pathname.replace(/^\/nvr-bay\//, '');
  assert.match(new URL(url).search, /^\?t=\d+$/, 'never a cached copy');
  const f = path.join(dir, rel);
  return fs.existsSync(f) ? new Response(fs.readFileSync(f), { status: 200 }) : new Response('', { status: 404 });
};

test('the downloaded site is taken only when its update files match the live page\u2019s byte for byte', async () => {
  const groups = listGroups(ROOT);
  assert.deepEqual(idFiles(groups).filter(f => f.required).map(f => f.rel), ['data/latest.json', 'map/ratings/index.json', 'map/fc/meta.json']);
  const live = baseSite(), down = baseSite();
  assert.deepEqual(await matchesLive(down, { groups, fetchImpl: servedFrom(live) }), { ok: true });
  // A newer update went live meanwhile.
  fs.writeFileSync(path.join(live, 'map/fc/meta.json'), JSON.stringify({ run: '2026-12-18T19:45', layers: {} }));
  const m = await matchesLive(down, { groups, fetchImpl: servedFrom(live) });
  assert.equal(m.ok, false);
  assert.match(m.why, /map\/fc\/meta\.json differs/);
  // Another group's files are compared when the download has them, and may be absent.
  const live2 = baseSite(), down2 = baseSite();
  fs.rmSync(path.join(down2, 'map/fc-va'), { recursive: true });
  assert.equal((await matchesLive(down2, { groups, fetchImpl: servedFrom(live2) })).ok, true);
  fs.writeFileSync(path.join(down2, 'data/latest-va.json'), '{}');
  assert.equal((await matchesLive(down2, { groups, fetchImpl: servedFrom(live2) })).ok, false);
  // Maryland's must be there.
  fs.rmSync(path.join(down2, 'map/ratings/index.json'));
  assert.match((await matchesLive(down2, { groups, fetchImpl: servedFrom(live2) })).why, /not in the download/);
});

test('a code publish carries a light file forward only when it sits on the publish\u2019s own update', async () => {
  const groups = listGroups(ROOT);
  const live = baseSite(), site = baseSite();
  const mk = (group, base_run) => JSON.stringify({ format: FORMAT, group, base_run, slot: '14:30', label: '2:30 pm', alerts: [], stations: {}, rivers: {}, health: [] });
  fs.writeFileSync(path.join(live, 'data/live.json'), mk('md', MD_REPORT.run.id));
  fs.writeFileSync(path.join(live, 'data/live-va.json'), mk('va', '2026-12-18T04:30'));
  const done = await carryForward(site, { groups, fetchImpl: servedFrom(live) });
  assert.deepEqual(done.map(d => [d.group, d.kept]), [['md', true], ['va', false]]);
  assert.ok(fs.readFileSync(path.join(site, 'data/live.json')).equals(fs.readFileSync(path.join(live, 'data/live.json'))), 'byte for byte');
  assert.ok(!fs.existsSync(path.join(site, 'data/live-va.json')), 'left out');
  // None on the live page, or not readable: left out.
  const site2 = baseSite();
  fs.rmSync(path.join(live, 'data/live.json'));
  fs.writeFileSync(path.join(live, 'data/live-va.json'), 'not json');
  assert.deepEqual((await carryForward(site2, { groups, fetchImpl: servedFrom(live) })).map(d => d.kept), [false, false]);
  assert.ok(!fs.existsSync(path.join(site2, 'data/live.json')));
});

// The workflow. Nothing in it can publish after a failure, except the one
// second try of a failed publish, with the same upload.
const wf = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/light.yml'), 'utf8'));
const job = wf.jobs.light;

test('light.yml: started by hand or by the owners\u2019 scheduled task only, in the Bay report\u2019s queue, 4 minutes at most', () => {
  assert.deepEqual(Object.keys(wf.on), ['workflow_dispatch'], 'no schedule');
  assert.deepEqual(wf.permissions, { contents: 'read', pages: 'write', 'id-token': 'write', actions: 'read' });
  assert.deepEqual(wf.concurrency, { group: 'bay-report', 'cancel-in-progress': false, queue: 'max' });
  assert.equal(job['timeout-minutes'], 4);
  assert.equal(job.environment.name, 'github-pages');
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/light.yml'), 'utf8');
  assert.doesNotMatch(text, /git push|git commit|contents: write/);
  const runs = job.steps.map(s => s.run || '').join('\n');
  assert.doesNotMatch(runs, /npm (test|ci|install)|python|pip /, 'no tests and no Python');
});

test('light.yml: should-run gates every later step; a failure skips the rest; only a failed publish gets one second try', () => {
  const steps = job.steps;
  const at = steps.findIndex(s => s.id === 'should');
  assert.equal(steps[at].run, 'node src/light.mjs --should-run');
  const pub = steps.findIndex(s => s.id === 'deploy');
  for (const s of steps.slice(at + 1, pub)) {
    assert.equal(s.if, "steps.should.outputs.go == 'true'", `${s.name || s.uses} runs only when go is true`);
    assert.equal(s['continue-on-error'], undefined, `${s.name || s.uses} stops the job when it fails`);
  }
  for (const s of steps) assert.doesNotMatch(String(s.if || ''), /always\(\)|failure\(\)|cancelled\(\)/);
  const order = ['node src/light-site.mjs --find "$RUNNER_TEMP/site"', 'node src/light.mjs --build', 'node src/light-site.mjs --check "$RUNNER_TEMP/site"', 'actions/upload-artifact@v4', 'actions/upload-pages-artifact@v3', 'actions/deploy-pages@v4'];
  const idx = order.map(o => steps.findIndex(s => (s.run || s.uses || '').startsWith(o)));
  assert.ok(idx.every(i => i > at), JSON.stringify(idx));
  assert.deepEqual([...idx].sort((a, b) => a - b), idx, 'in this order');
  // The publish: a failed first try is followed by one more with the same
  // upload, after a wait of up to 2 minutes (the wait that worked for all 8
  // refused publishes, 14 to 26 Dec 2026). Nothing else is retried.
  const pubs = steps.filter(s => s.uses?.startsWith('actions/deploy-pages'));
  assert.equal(pubs.length, 2, 'a first try and one second try');
  assert.equal(steps[pub], pubs[0]);
  assert.equal(steps[pub].uses, 'actions/deploy-pages@v4');
  assert.equal(steps[pub].if, "steps.should.outputs.go == 'true'");
  assert.equal(steps[pub]['continue-on-error'], true, 'a failed first try leaves room for the second');
  const still = steps[pub - 1], wait = steps[pub + 1], again = steps[pub + 2];
  assert.equal(steps.length, pub + 3, 'the second try is the last step');
  assert.equal(still.name, 'Still time to publish');
  assert.equal(still.if, "steps.should.outputs.go == 'true'");
  assert.ok(steps.indexOf(still) > steps.findIndex(s => s.uses?.startsWith('actions/upload-pages-artifact')), 'after the uploads');
  const failed = "steps.should.outputs.go == 'true' && steps.deploy.outcome == 'failure'";
  assert.equal(wait.name, 'Wait before the second try');
  assert.equal(wait.if, failed);
  assert.equal(wait['continue-on-error'], undefined, 'too late for a second try fails the job');
  assert.equal(again, pubs[1]);
  assert.equal(again.id, 'deploy2');
  assert.equal(again.if, failed);
  assert.equal(again['continue-on-error'], undefined, 'a second failure fails the job');
  assert.equal(job.environment.url, '${{ steps.deploy.outputs.page_url || steps.deploy2.outputs.page_url }}');
  const used = /used=\$\(\( \$\(date \+%s\) - \$\(cat "\$RUNNER_TEMP\/light-started"\) \)\)/;
  for (const x of [still, wait]) assert.match(x.run, used);
  assert.equal(still.id, 'still');
  assert.match(still.run, /if \[ "\$used" -gt \d+ \]; then .*exit 1; fi\n\s*wait=\$\(\( \d+ - used \)\); if \[ "\$wait" -lt \d+ \]; then wait=\d+; fi\n[^\n]*\n\s*echo "timeout=\$\(\( wait \* 1000 \)\)" >> "\$GITHUB_OUTPUT"\s*$/);
  assert.match(wait.run, /if \[ "\$used" -gt \d+ \]; then .*exit 1; fi\n\s*wait=\$\(\( \d+ - used \)\); if \[ "\$wait" -gt \d+ \]; then wait=\d+; fi\n[^\n]*\n\s*sleep "\$wait"\s*$/);
  assert.deepEqual(steps[pub].with, { timeout: '${{ steps.still.outputs.timeout }}' }, 'the first try waits as long as the check says');
  assert.deepEqual(Object.keys(again.with), ['timeout']);
  // The numbers, read from the steps.
  const num = (re, t) => Number(re.exec(t)[1]);
  const lastFirst = num(/-gt (\d+) \]/, still.run);             // no first try after this many seconds
  const firstUntil = num(/wait=\$\(\( (\d+) - used/, still.run);  // the first try waits until about here
  const firstMin = num(/-lt (\d+) \]/, still.run);              // and at least this long
  const lastSecond = num(/-gt (\d+) \]/, wait.run);             // no second try after a first try ending later
  const secondBy = num(/wait=\$\(\( (\d+) - used/, wait.run);    // the second try starts by here
  const nap = num(/then wait=(\d+); fi/, wait.run);              // waiting at most this long
  const secondFor = again.with.timeout / 1000;
  assert.equal(nap, 120, 'the wait that published all 8 refused publishes, 14 to 26 Dec 2026');
  // What each try can add to its own wait, the largest seen from 14 to 26
  // Dec 2026: up to 3.5 s from the job's start to the start note, 1 s of
  // rounding, up to 2.3 s before deploy-pages makes the publish and starts
  // its clock, then its timeout, checked only after each 5 s pause and
  // status request (up to about 0.6 s), then the cancel (about 0.3 s). With
  // GitHub answering normally; if it stalls, the job's limit stops it.
  const extra = 3.5 + 1 + 2.3 + 5.6 + 0.3;
  const limit = job['timeout-minutes'] * 60;
  // The first try: from its latest start with its shortest wait, and from
  // an early start with its longest wait.
  assert.ok(lastFirst + firstMin + extra <= limit - 5, `a late first try ends by ${lastFirst + firstMin + extra} s`);
  const earlyEnd = firstUntil + extra;
  assert.ok(earlyEnd <= limit - 5, `an early first try ends by ${earlyEnd} s`);
  assert.ok(earlyEnd - 3.5 <= lastSecond, 'an early first try still leaves time for the second');
  // The second try.
  assert.ok(secondBy + 1 + secondFor + extra <= limit - 5, `the second try ends by ${secondBy + 1 + secondFor + extra} s`);
  assert.ok(secondBy - lastSecond >= 20, 'a second try waits at least 20 s');
  assert.ok(firstMin >= 45 && secondFor >= 45, 'each try waits at least 45 s (a normal publish takes 6 to 12)');
  // Nothing is uploaded with more than 150 of the 240 seconds used.
  assert.equal(steps[0].run, 'date +%s > "$RUNNER_TEMP/light-started"');
  const late = steps.findIndex(s => s.name === 'Enough time left to publish');
  assert.ok(late > idx[2] && late < idx[3], 'after the check, before the uploads');
  assert.match(steps[late].run, /-gt 150 \]; then .*exit 1/);
  const build = steps[idx[1]];
  assert.match(build.run, /--site "\$RUNNER_TEMP\/site"/);
  assert.match(build.run, /--slot "\$\{\{ steps\.should\.outputs\.slot \}\}"/);
  const hist = steps[idx[3]];
  assert.equal(hist.with.name, 'light-${{ steps.should.outputs.day }}-${{ steps.should.outputs.key }}');
  assert.equal(hist.with['retention-days'], 3);
  const up = steps[idx[4]];
  assert.equal(up.with.path, '${{ runner.temp }}/site');
  assert.equal(up.with['retention-days'], 3);
  assert.equal(steps[idx[0]].env.GITHUB_TOKEN, '${{ github.token }}');
});

// Where the downloads come from: only this repository's own runs on main,
// started by a schedule, a dispatch or a push. A fork's pull request can run
// a changed workflow and upload an artifact of the same name; it is never
// published (the site) or saved (the light history).
const REPO = 'owner/nvr-bay';
const ghRun = (id, over = {}) => ({ id, name: 'Light refresh', run_number: id, updated_at: `2026-12-18T19:${String(10 + id).padStart(2, '0')}:00Z`, event: 'workflow_dispatch', head_branch: 'main', head_repository: { full_name: REPO }, ...over });
const FORK = [ghRun(9, { event: 'pull_request', head_repository: { full_name: 'someone/nvr-bay' } }), ghRun(8, { event: 'pull_request', head_branch: 'main', head_repository: { full_name: REPO } }), ghRun(7, { head_repository: { full_name: 'someone/nvr-bay' } }), ghRun(6, { head_branch: 'fix' }), ghRun(5, { event: 'pull_request_target' })];

test('trusted runs: this repository\u2019s own, on main, by schedule, dispatch or push', () => {
  for (const event of ['schedule', 'workflow_dispatch', 'push']) assert.ok(trustedRun(ghRun(1, { event }), REPO), event);
  for (const r of FORK) assert.equal(trustedRun(r, REPO), false, JSON.stringify(r));
  assert.equal(trustedRun(ghRun(1), null), false);
});

test('the live site is downloaded only from a trusted publish, never a fork\u2019s pull request run', async () => {
  const asked = [];
  const gh = { repo: REPO, api: async p => {
    asked.push(p);
    if (p.startsWith('actions/workflows/')) return { workflow_runs: p.includes('light.yml') ? [...FORK, ghRun(1)] : [] };
    const id = Number(p.match(/runs\/(\d+)\//)[1]);
    return { artifacts: [{ id: 100 + id, name: 'github-pages', expired: false }] };
  } };
  const c = await candidates(gh);
  assert.deepEqual(c.map(x => x.run.id), [1]);
  assert.ok(asked.filter(p => p.startsWith('actions/workflows/')).every(p => p.includes('branch=main')));
  assert.ok(!asked.some(p => FORK.some(r => p.includes(`runs/${r.id}/`))), 'a fork\u2019s run is not even looked at');
});

test('the light history saves only artifacts uploaded by the light refresh\u2019s own trusted runs', async () => {
  const day = '2026-12-18', name = `light-${day}-1430`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'light-art-'));
  fs.writeFileSync(path.join(tmp, '1430.json.gz'), zlib.gzipSync(JSON.stringify({ format: 'nvr-light-run/1', day, slot: '14:30', groups: {} })));
  execFileSync('zip', ['-q', '-j', path.join(tmp, 'a.zip'), path.join(tmp, '1430.json.gz')]);
  const zip = fs.readFileSync(path.join(tmp, 'a.zip'));
  const asked = [];
  const json = b => new Response(JSON.stringify(b), { status: 200 });
  const fetchImpl = async url => {
    asked.push(url);
    if (url.includes('/actions/workflows/light.yml/runs')) return json({ workflow_runs: [...FORK, ghRun(1)] });
    if (url.endsWith('/zip')) return new Response(zip, { status: 200 });
    // The fork's artifact is the newer one, and is still never taken.
    if (url.includes(`name=${name}&`)) return json({ artifacts: [
      { id: 509, name, expired: false, created_at: '2026-12-18T19:40:00Z', workflow_run: { id: 9 } },
      { id: 501, name, expired: false, created_at: '2026-12-18T19:33:00Z', workflow_run: { id: 1 } },
    ] });
    if (url.includes('/actions/artifacts?name=')) return json({ artifacts: [{ id: 600, name: url.match(/name=([^&]+)/)[1], expired: false, created_at: '2026-12-18T19:00:00Z', workflow_run: { id: 7 } }] });
    return new Response('no', { status: 404 });
  };
  const records = await githubArtifacts({ token: 't', repo: REPO, fetchImpl })(day);
  assert.deepEqual(records.map(r => r.slot), ['14:30']);
  const downloads = asked.filter(u => u.endsWith('/zip'));
  assert.deepEqual(downloads, [`https://api.github.com/repos/${REPO}/actions/artifacts/501/zip`]);
  assert.equal(asked.filter(u => u.includes('/actions/workflows/light.yml/runs')).length, 1, 'the light runs are listed once');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a slow GitHub never holds up a full update: the light history step has its own 2-minute limit', () => {
  const steps = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/bay-report.yml'), 'utf8')).jobs.report.steps;
  const s = steps.find(x => x.name === 'Save the light refreshes of finished days');
  assert.equal(s['timeout-minutes'], 2);
  assert.equal(s['continue-on-error'], true);
});

test('a light refresh reads main as it is when it starts, so one queued behind a full update sees it saved', () => {
  const co = job.steps.filter(x => x.uses?.startsWith('actions/checkout'));
  assert.equal(co.length, 1);
  assert.equal(co[0].with?.ref, 'main');
  assert.ok(job.steps.indexOf(co[0]) < job.steps.findIndex(s => s.id === 'should'), 'before the check that reads the archive');
});

test('a code publish builds main as it is when it starts, so a queued one never puts back an older update', () => {
  const steps = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/pages.yml'), 'utf8')).jobs.publish.steps;
  const co = steps.filter(x => x.uses?.startsWith('actions/checkout'));
  assert.equal(co.length, 1);
  assert.equal(co[0].with?.ref, 'main');
});

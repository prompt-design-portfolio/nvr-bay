#!/usr/bin/env node
// The buoys' latest readings and their last 24 hours, for the Hot Map's
// forecast tables ("forecast against measured") and 24-hour graphs. Built
// from the same NDBC answers as the report of the same update (the raw
// answers in the archive), so every panel on the page shows one snapshot
// and the file carries that update's id. Each reading is checked with the
// report's own rules (fresh, in range, not flagged) and converted the same
// way, so the same NDBC row always gives the same number on the page. No AI,
// nothing estimated, nothing fetched here.
//
//   node src/buoys.mjs [--out site/map/fc]     from the latest archived update
//   node src/buoys.mjs --group <id> --out dir   another group's (its own archive)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestRun, readGz, slotFor } from './runs.mjs';
import { stationReadings, judge } from './report.mjs';
import { loadGroup, outPaths } from './groups.mjs';
import { ndbcRows } from './parse.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KN = 1.943844, FT = 3.280840;
const cToF = c => c * 9 / 5 + 32;
const r2 = v => (v == null ? null : Math.round(v * 100) / 100);

export function buoyStations(config) {
  const seen = new Set(), out = [];
  for (const r of config.regions) for (const s of r.stations) if (s.source === 'ndbc' && !seen.has(s.id)) { seen.add(s.id); out.push(s); }
  return out;
}

export function measured(config, raw, now, run = null) {
  const stations = {};
  for (const s of buoyStations(config)) {
    const got = stationReadings(s, raw);
    const readings = {};
    for (const kind of ['wind', 'waves', 'water_temperature']) {
      if (!got[kind]) continue;
      const v = got[kind];
      const j = judge(v, { kind, now, config, lastGood: null });
      readings[kind] = j.ok ? { ok: true, ...v, at: v.at.toISOString() } : { ok: false, why: j.why, last_good: j.last_good };
    }
    const rows = ndbcRows(raw[`ndbc:${s.id}`], { wspd: 'WSPD', gst: 'GST', wdir: 'WDIR', wvht: 'WVHT', dpd: 'DPD', atmp: 'ATMP', wtmp: 'WTMP', pres: 'PRES' });
    // Wave period and air temperature (not in the morning report), from the
    // newest row that has them, judged by the same freshness rule as waves.
    // Pressure (mb, NDBC's PRES; "MM" is no reading) has its own rule: the
    // report's air pressure freshness and range (config/stations.json). A
    // buoy whose rows hold no pressure gets no pressure entry at all (most
    // Bay buoys send "MM"; Thomas Point Light reports it).
    const extra = {};
    if (!rows.error) {
      for (const [name, col, conv, kind, range] of [['period', 'dpd', v => v, 'waves'], ['air', 'atmp', cToF, 'water_temperature'],
        ['pressure', 'pres', v => v, 'air_pressure', config.ranges?.air_pressure]]) {
        const row = rows.rows.find(r => r[col] != null);
        if (!row) continue;
        const age = (now - row.at) / 60000, v = r2(conv(row[col]));
        const unit = name === 'pressure' ? { unit: 'mb' } : {};
        if (range && (v < range[0] || v > range[1])) extra[name] = { ok: false, why: `reading ${v} out of range`, last_good: null, ...unit };
        else extra[name] = age <= config.fresh_minutes[kind] && age >= -15 ? { ok: true, value: v, ...unit, at: row.at.toISOString() } : { ok: false, why: `last reading ${Math.round(age / 60)} hours old`, last_good: row.at.toISOString(), ...unit };
      }
    }
    const series = rows.error ? [] : rows.rows.slice().reverse().map(r => ({
      at: r.at.toISOString(), wspd: r2(r.wspd == null ? null : r.wspd * KN), gst: r2(r.gst == null ? null : r.gst * KN), wdir: r.wdir,
      wvht: r2(r.wvht == null ? null : r.wvht * FT), dpd: r.dpd,
    }));
    stations[s.id] = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, link: `https://www.ndbc.noaa.gov/station_page.php?station=${s.id.toLowerCase()}`, readings, extra, series, error: rows.error || null };
  }
  return { format: 'nvr-hot-measured/1', made: now.toISOString(), run: run || null, source: 'NOAA National Data Buoy Center', stations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out'), gi = process.argv.indexOf('--group');
  const group = gi > 0 ? process.argv[gi + 1] : 'md';
  const loaded = group === 'md' ? null : loadGroup(ROOT, group);
  const out = i > 0 ? process.argv[i + 1] : loaded ? outPaths(ROOT, loaded.group).forecast : path.join(ROOT, 'site', 'map', 'fc');
  const config = loaded ? loaded.config : JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'stations.json'), 'utf8'));
  const run = latestRun(ROOT, group);
  if (!run) { console.error('measured: no update in the archive.'); process.exit(1); }
  const report = JSON.parse(fs.readFileSync(run.report, 'utf8'));
  const raw = readGz(run.raw);
  const m = measured(config, raw, new Date(report.generated_at), report.run || slotFor(new Date(report.generated_at)));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'measured.json'), JSON.stringify(m));
  const live = Object.values(m.stations).filter(s => s.readings.wind?.ok).length;
  console.log(`measured: update ${m.run.id}, ${Object.keys(m.stations).length} buoys, ${live} with wind at the time of the update`);
}

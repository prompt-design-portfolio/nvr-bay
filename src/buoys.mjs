#!/usr/bin/env node
// The buoys' latest readings and their last 24 hours, for the Hot Map's
// forecast tables ("forecast against measured") and 24-hour graphs. Runs
// with each forecast (4 times a day), so the readings are newer than the
// morning report's. Each reading is checked with the report's own rules
// (fresh, in range, not flagged) and converted the same way, so the same
// NDBC row always gives the same number on the page. No AI, nothing
// estimated.
//
//   node src/buoys.mjs [--out site/map/fc]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAll } from './sources.mjs';
import { stationReadings, judge } from './report.mjs';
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

export function measured(config, raw, now) {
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
    const rows = ndbcRows(raw[`ndbc:${s.id}`], { wspd: 'WSPD', gst: 'GST', wdir: 'WDIR', wvht: 'WVHT', dpd: 'DPD', atmp: 'ATMP', wtmp: 'WTMP' });
    // Wave period and air temperature (not in the morning report), from the
    // newest row that has them, judged by the same freshness rule as waves.
    const extra = {};
    if (!rows.error) {
      for (const [name, col, conv, kind] of [['period', 'dpd', v => v, 'waves'], ['air', 'atmp', cToF, 'water_temperature']]) {
        const row = rows.rows.find(r => r[col] != null);
        if (!row) continue;
        const age = (now - row.at) / 60000;
        extra[name] = age <= config.fresh_minutes[kind] && age >= -15 ? { ok: true, value: r2(conv(row[col])), at: row.at.toISOString() } : { ok: false, why: `last reading ${Math.round(age / 60)} hours old`, last_good: row.at.toISOString() };
      }
    }
    const series = rows.error ? [] : rows.rows.slice().reverse().map(r => ({
      at: r.at.toISOString(), wspd: r2(r.wspd == null ? null : r.wspd * KN), gst: r2(r.gst == null ? null : r.gst * KN), wdir: r.wdir,
      wvht: r2(r.wvht == null ? null : r.wvht * FT), dpd: r.dpd,
    }));
    stations[s.id] = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, link: `https://www.ndbc.noaa.gov/station_page.php?station=${s.id.toLowerCase()}`, readings, extra, series, error: rows.error || null };
  }
  return { format: 'nvr-hot-measured/1', made: now.toISOString(), source: 'NOAA National Data Buoy Center', stations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = i > 0 ? process.argv[i + 1] : path.join(ROOT, 'site', 'map', 'fc');
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'stations.json'), 'utf8'));
  const reqs = buoyStations(config).map(s => ({ key: `ndbc:${s.id}`, url: `https://www.ndbc.noaa.gov/data/realtime2/${s.id}.txt` }));
  const raw = await fetchAll(reqs);
  const m = measured(config, raw, new Date());
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'measured.json'), JSON.stringify(m));
  const live = Object.values(m.stations).filter(s => s.readings.wind?.ok).length;
  console.log(`measured: ${Object.keys(m.stations).length} buoys, ${live} with wind now`);
}

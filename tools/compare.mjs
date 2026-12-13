#!/usr/bin/env node
// The trial check: for a day in the archive, ask each source again for the
// exact reading the report used (CO-OPS in CSV instead of JSON, at that
// reading's own time) and list every value that does not match. Also lists
// the official page for each station, for a look by eye.
//
//   NODE_USE_ENV_PROXY=1 node tools/compare.mjs 2026-12-13
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coopsTime } from '../src/time.mjs';
import { fetchOne } from '../src/sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const day = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) { console.error('Give the day, e.g. 2026-12-13'); process.exit(2); }
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'archive', ...day.split('-'), 'report.json'), 'utf8'));

const rows = [], problems = [];
for (const r of report.regions) for (const s of r.stations) {
  if (s.source !== 'coops') continue;
  for (const [kind, v] of Object.entries(s.readings)) {
    if (!v.ok) continue;
    const t = new Date(v.at);
    const q = kind === 'water_level' ? 'product=water_level&datum=MLLW' : `product=${kind}`;
    const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=${s.id}&${q}&units=english&time_zone=gmt&format=csv&application=nvr_bay_check&begin_date=${encodeURIComponent(coopsTime(t))}&end_date=${encodeURIComponent(coopsTime(t))}`;
    const got = await fetchOne({ key: 'check', url });
    const line = (got.body || '').trim().split('\n')[1] || '';
    const cells = line.split(',').map(x => x.trim());
    const theirs = kind === 'wind' ? Number(cells[1]) : Number(cells[1]);
    const ours = kind === 'wind' ? v.speed : v.value;
    const same = got.status === 200 && Math.abs(theirs - ours) < 1e-9;
    rows.push(`${same ? 'same' : 'DIFF'}  ${s.name.padEnd(18)} ${kind.padEnd(18)} report ${ours}  source ${Number.isNaN(theirs) ? '(none)' : theirs}  at ${v.at}`);
    if (!same) problems.push(`${s.name} ${kind}`);
  }
}
console.log(`Trial check for ${day} (report built ${report.generated_at})\n`);
console.log(rows.join('\n'));
console.log('\nLook by eye at:');
for (const r of report.regions) for (const s of r.stations) console.log(`  ${s.name}: ${s.link}`);
for (const r of report.regions) console.log(`  ${r.name} forecast: ${r.forecast.link}`);
console.log(problems.length ? `\n${problems.length} difference(s): ${problems.join('; ')}` : '\nEvery value matches its source.');
process.exit(problems.length ? 1 : 0);

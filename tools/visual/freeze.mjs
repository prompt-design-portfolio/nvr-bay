// Keeps a frozen copy of the data the Hot Map opens with, from this working
// tree's own files (site/data and the ratings built from the archive), laid
// out as the site serves it, for server.mjs --snap and the visual tests.
//
//   node tools/visual/freeze.mjs <out-dir> [--species white-perch,striped-bass] [--group va]
//
// The report and the ratings must be from the same update; the large files
// are kept gzipped (the server sends them as Pages would).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = path.join(REPO, 'site');
const out = process.argv[2];
if (!out) { console.error('Usage: node tools/visual/freeze.mjs <out-dir> [--species a,b] [--group va]'); process.exit(2); }
const i = process.argv.indexOf('--species');
const species = (i > 0 ? process.argv[i + 1] : 'white-perch').split(',');
// --group: another group's data alone (its report, ratings and rules, under
// its own names: data/latest-va.json, map/ratings/va/), for a test that
// moves the map into that group; the regions list is the main copy's.
const j = process.argv.indexOf('--group'), group = j > 0 ? process.argv[j + 1] : null;
const R = group ? `map/ratings/${group}` : 'map/ratings', U = group ? `map/rules/${group}` : 'map/rules', REPORT = group ? `data/latest-${group}.json` : 'data/latest.json';
const rebuild = group ? ['src/run.mjs', '--group', group, '--rebuild-map'] : ['src/run.mjs', '--rebuild-map'];

// The ratings files are built from the archive, not kept in the repository.
if (!fs.existsSync(path.join(SITE, R, 'index.json'))) execFileSync('node', rebuild, { cwd: REPO, stdio: 'inherit' });
const read = p => JSON.parse(fs.readFileSync(path.join(SITE, p), 'utf8'));
const report = read(REPORT).run?.id, ratings = read(`${R}/index.json`).run?.id;
if (!report || report !== ratings) { console.error(`The report (${report}) and the ratings (${ratings}) are not from the same update: run node ${rebuild.join(' ')} first.`); process.exit(1); }

const files = [[REPORT, true], ...(group ? [] : [['data/regions.json', false]]), [`${R}/index.json`, false], [`${R}/stations.json`, false], [`${U}/conditions.json`, false],
  ...species.flatMap(s => [[`${R}/${s}.json`, true], [`${U}/${s}.json`, false]])];
for (const [f, gz] of files) {
  const body = fs.readFileSync(path.join(SITE, f)), to = path.join(out, gz ? `${f}.gz` : f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, gz ? zlib.gzipSync(body, { level: 9 }) : body);
}
console.log(`Froze ${group ? `${group}'s ` : ''}update ${report} (${species.join(', ')}) in ${out}: ${files.length} files.`);

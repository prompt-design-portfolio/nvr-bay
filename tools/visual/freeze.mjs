// Keeps a frozen copy of the data the Hot Map opens with, from this working
// tree's own files (site/data and the ratings built from the archive), laid
// out as the site serves it, for server.mjs --snap and the visual tests.
//
//   node tools/visual/freeze.mjs <out-dir> [--species white-perch,striped-bass]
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
if (!out) { console.error('Usage: node tools/visual/freeze.mjs <out-dir> [--species a,b]'); process.exit(2); }
const i = process.argv.indexOf('--species');
const species = (i > 0 ? process.argv[i + 1] : 'white-perch').split(',');

// The ratings files are built from the archive, not kept in the repository.
if (!fs.existsSync(path.join(SITE, 'map/ratings/index.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: REPO, stdio: 'inherit' });
const read = p => JSON.parse(fs.readFileSync(path.join(SITE, p), 'utf8'));
const report = read('data/latest.json').run?.id, ratings = read('map/ratings/index.json').run?.id;
if (!report || report !== ratings) { console.error(`The report (${report}) and the ratings (${ratings}) are not from the same update: run node src/run.mjs --rebuild-map first.`); process.exit(1); }

const files = [['data/latest.json', true], ['data/regions.json', false], ['map/ratings/index.json', false], ['map/ratings/stations.json', false], ['map/rules/conditions.json', false],
  ...species.flatMap(s => [[`map/ratings/${s}.json`, true], [`map/rules/${s}.json`, false]])];
for (const [f, gz] of files) {
  const body = fs.readFileSync(path.join(SITE, f)), to = path.join(out, gz ? `${f}.gz` : f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, gz ? zlib.gzipSync(body, { level: 9 }) : body);
}
console.log(`Froze update ${report} (${species.join(', ')}) in ${out}: ${files.length} files.`);

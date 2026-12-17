// Place names for the Hot Map's satellite view (owners, 14 Dec 2026), from
// the USGS Geographic Names Information System (GNIS), which is public
// domain. Run by hand when the names need refreshing:
//   node src/build-labels.mjs <folder with DomesticNames_MD.txt, _VA, _DE>
// Download: https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/
// Writes site/map/labels.json: one point per name, with a tier that sets
// the zoom it appears at. Nothing is made up: every name and position is
// GNIS's own.
// Another group's labels (Virginia), from every DomesticNames file in the
// folder, inside that group's labels_box, to its own file (files.labels):
//   node src/build-labels.mjs <folder> --group va
import fs from 'node:fs';
import path from 'node:path';

const BOX = [-78.2, 37.4, -75.0, 40.1];   // the map's own limits
export const TIERS = {
  city: 1,      // incorporated cities ("City of …")
  river: 2,     // named rivers (at GNIS's point, usually the mouth)
  town: 3,      // incorporated towns and villages
  water: 3,     // bays, sounds and harbors
  island: 4,    // islands
  cdp: 4,       // census-designated places (Solomons, Deale, Shady Side …)
};

function parse(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split('|');
  return lines.map(l => Object.fromEntries(l.split('|').map((v, i) => [head[i], v])));
}

export function pick(rows, box = BOX) {
  const out = [], seen = new Set();
  for (const r of rows) {
    const lat = Number(r.prim_lat_dec), lon = Number(r.prim_long_dec);
    if (!lat || !lon || lon < box[0] || lat < box[1] || lon > box[2] || lat > box[3]) continue;
    const n = r.feature_name || '', c = r.feature_class;
    if (/\(historical\)/i.test(n)) continue;
    let kind = null, name = n;
    if (c === 'Civil' && /^City of /.test(n)) { kind = 'city'; name = n.replace(/^City of /, ''); }
    else if (c === 'Civil' && /^(Town|Village) of /.test(n)) { kind = 'town'; name = n.replace(/^(Town|Village) of /, ''); }
    else if (c === 'Census') { kind = 'cdp'; name = n.replace(/ Census Designated Place$/, ''); }
    else if (c === 'Stream' && / River$/.test(n)) kind = 'river';
    else if (c === 'Bay' && / (Bay|Sound|Harbor)$/.test(n)) kind = 'water';
    else if (c === 'Island' && / Island$/.test(n)) kind = 'island';
    if (!kind) continue;
    const key = `${kind}|${name}|${lat.toFixed(2)}|${lon.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [Number(lon.toFixed(5)), Number(lat.toFixed(5))] }, properties: { name, kind, tier: TIERS[kind] } });
  }
  return out.sort((a, b) => a.properties.tier - b.properties.tier || a.properties.name.localeCompare(b.properties.name));
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--group') && process.argv[process.argv.indexOf('--group') + 1] !== 'md') {
  const dir = process.argv[2], id = process.argv[process.argv.indexOf('--group') + 1];
  const { loadGroup, outPaths } = await import('./groups.mjs');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const { group } = loadGroup(root, id), file = outPaths(root, group).labels;
  const files = fs.readdirSync(dir, { recursive: true }).filter(f => /DomesticNames_[A-Z]{2}\.txt$/.test(f)).sort();
  if (!files.length) { console.error('Give the folder that holds the GNIS DomesticNames text files.'); process.exit(1); }
  const states = files.map(f => f.match(/DomesticNames_([A-Z]{2})\.txt$/)[1]);
  const features = pick(files.flatMap(f => parse(fs.readFileSync(path.join(dir, f), 'utf8'))), group.map.labels_box);
  const out = { type: 'FeatureCollection', source: `USGS Geographic Names Information System (GNIS), DomesticNames for ${states.join(', ')}`, source_url: 'https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/', licence: 'Public domain (US Government work)', features };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out));
  const by = {}; for (const f of features) by[f.properties.kind] = (by[f.properties.kind] || 0) + 1;
  console.log(`${features.length} names in ${path.relative(root, file)}`, by);
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) { console.error('Give the folder that holds the GNIS DomesticNames text files.'); process.exit(1); }
  const files = fs.readdirSync(dir, { recursive: true }).filter(f => /DomesticNames_(MD|VA|DE)\.txt$/.test(f));
  if (files.length !== 3) { console.error(`Expected the MD, VA and DE files, found ${files.length}.`); process.exit(1); }
  const features = pick(files.flatMap(f => parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
  const out = { type: 'FeatureCollection', source: 'USGS Geographic Names Information System (GNIS), DomesticNames for MD, VA and DE', source_url: 'https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/', licence: 'Public domain (US Government work)', features };
  fs.writeFileSync('site/map/labels.json', JSON.stringify(out));
  const by = {}; for (const f of features) by[f.properties.kind] = (by[f.properties.kind] || 0) + 1;
  console.log(`${features.length} names`, by);
}

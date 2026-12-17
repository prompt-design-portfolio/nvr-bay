#!/usr/bin/env node
// A private preview of the page with every group switched on, Virginia
// included, built in preview/site/ (not kept in git, never published).
//
//   node src/run.mjs --group va --no-archive [--replay raw.json --now ISO]
//                                     Virginia's report and ratings, into preview/site/
//   node tools/preview.mjs            then this: Maryland's page (a copy of site/),
//                                     and a regions list naming every group
//
// Serve preview/site/ with a static server that answers HTTP range
// requests (the chart tiles are read in ranges).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listGroups, outPaths } from '../src/groups.mjs';
import { regionsIndex, writeRegionsIndex } from '../src/run.mjs';
import { writeGroupAbout } from '../src/about-group.mjs';
export { groupAbout, writeGroupAbout } from '../src/about-group.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildPreview(root = ROOT) {
  const out = path.join(root, 'preview', 'site');
  fs.mkdirSync(out, { recursive: true });
  // Maryland's page and files exactly as published. A group's own files in
  // preview/site/ (latest-va.json, places-va.json, ratings/va/ ...) have
  // other names, so the copy leaves them alone.
  fs.cpSync(path.join(root, 'site'), out, { recursive: true, force: true });
  const groups = listGroups(root);
  const missing = [];
  for (const g of groups) {
    for (const [k, p] of Object.entries(outPaths(root, { ...g, public: false }))) {
      const there = g.public === true ? path.join(root, 'site', g.files[k]) : p;
      if (!fs.existsSync(there)) missing.push(`${g.id} ${k}: ${path.relative(root, there)}`);
    }
  }
  writeRegionsIndex(path.join(out, 'data', 'regions.json'), regionsIndex(root, groups));
  // Each other group's own lines for the How it works page (site/map/about.js):
  // its excluded areas, whose rules its water follows, and where its reef names come from.
  for (const g of groups) if (g.id !== 'md') writeGroupAbout(root, g, path.join(out, 'map', `about-${g.id}.json`));
  return { out, groups: groups.map(g => g.id), missing };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildPreview();
  console.log(`Preview written to ${path.relative(ROOT, r.out)}/ with groups: ${r.groups.join(', ')}.`);
  if (r.missing.length) {
    console.log('Files not built yet (the page shows these parts as missing):');
    for (const m of r.missing) console.log(`  ${m}`);
  }
}

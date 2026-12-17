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

// about-<group>.json, from config/exclusions/<group>.json and
// config/agencies.json: nothing in it is written by hand here.
export function groupAbout(root, g) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); } catch { return null; } };
  const ex = read(`config/exclusions/${g.id}.json`) || {};
  const ag = read('config/agencies.json')?.agencies || {};
  const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] != null).map(k => [k, o[k]]));
  return {
    format: 'nvr-about-group/1',
    group: g.id,
    checked: ex.checked || null,
    excluded: (ex.excluded || []).map(x => pick(x, ['id', 'name', 'cfr', 'rule', 'decision', 'buffer_m', 'until'])),
    not_excluded: (ex.not_excluded || []).map(x => pick(x, ['id', 'name', 'cfr', 'why'])),
    not_drawn: (ex.not_drawn || []).map(x => pick(x, ['name', 'cfr', 'why'])),
    // Every agency other than Maryland DNR (Maryland's own page names DNR).
    agencies: Object.fromEntries(Object.entries(ag).filter(([id]) => id !== 'md-dnr').map(([id, x]) => [id, pick(x, ['name', 'full_name', 'link', 'also', 'covers', 'link_checked'])])),
    reefs: 'Reef positions are NOAA\u2019s charted fish havens. The names of eleven of them come from the Virginia Marine Resources Commission\u2019s public artificial reef layer (VMRC), which states no licence; the owners chose to use them with this credit (17 Dec 2026): Asphalt Pile, Back River, Bluefish Rock, Cabbage Patch, East Ocean View, Mobjack Bay, Newport News Middle Ground, Poquoson, The Cell, Windmill Point and York Spit.',
  };
}
export function writeGroupAbout(root, g, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(groupAbout(root, g), null, 1) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildPreview();
  console.log(`Preview written to ${path.relative(ROOT, r.out)}/ with groups: ${r.groups.join(', ')}.`);
  if (r.missing.length) {
    console.log('Files not built yet (the page shows these parts as missing):');
    for (const m of r.missing) console.log(`  ${m}`);
  }
}

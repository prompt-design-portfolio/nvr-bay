// The map's groups: one state's part of the Bay each, built and served
// separately (owners' Stage 1 plan, 17 Dec 2026). A group's file in
// config/groups/ names its regions, its files and whether the public sees it.
//
// Maryland ("md") keeps its regions, stations and checks in
// config/stations.json, read unchanged, so its report and ratings are what
// they were (tests/golden-md.test.mjs); md.json adds only each region's
// agency. Another group holds its regions in its own file, inline or as
// paths of region files, and borrows the shared checks (fresh_minutes,
// ranges, links) from config/stations.json.
//
// A group that is not public builds into preview/site/ (not kept in git),
// never into site/, so nothing of it reaches the public page.
//
//   node src/groups.mjs --public     the public groups' ids, one a line (for the job)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const groupsDir = root => path.join(root, 'config', 'groups');

// Every group's file, Maryland first, then by id.
export function listGroups(root) {
  const dir = groupsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    .map(f => readJson(path.join(dir, f)))
    .sort((a, b) => (a.id === 'md' ? -1 : b.id === 'md' ? 1 : a.id.localeCompare(b.id)));
}

// A region given as a path is read from that file (relative to the repo).
const regionOf = (root, r) => (typeof r === 'string' ? readJson(path.join(root, r)) : r);

// { group, config }: config has the shape of config/stations.json, which
// the report, the ratings and the buoy tables read.
export function loadGroup(root, id) {
  const file = path.join(groupsDir(root), `${id}.json`);
  if (!fs.existsSync(file)) throw new Error(`No group "${id}" (config/groups/${id}.json).`);
  const group = readJson(file);
  if (group.id !== id) throw new Error(`config/groups/${id}.json names itself "${group.id}".`);
  const stations = readJson(path.join(root, 'config', 'stations.json'));
  const agencies = fs.existsSync(path.join(root, 'config', 'agencies.json')) ? readJson(path.join(root, 'config', 'agencies.json')).agencies : {};
  const regions = (group.regions || []).map(r => regionOf(root, r));
  for (const r of regions) if (r.agency && !agencies[r.agency]) throw new Error(`Region ${r.id} names agency "${r.agency}", which config/agencies.json does not list.`);
  let config;
  if (group.legacy_config) {
    // Maryland: the file exactly as it is, plus each region's agency.
    config = readJson(path.join(root, group.legacy_config));
    const agencyOf = Object.fromEntries(regions.map(r => [r.id, r.agency]));
    for (const r of config.regions) if (agencyOf[r.id]) r.agency = agencyOf[r.id];
  } else {
    config = {
      regions,
      fresh_minutes: stations.fresh_minutes,
      ranges: stations.ranges,
      // Agreement checks are between named stations; a group lists its own.
      agree: group.agree || [],
      links: { ...stations.links, agencies: Object.fromEntries(Object.entries(agencies).map(([k, a]) => [k, a.link])) },
      page_address: stations.page_address,
    };
  }
  return { group, config };
}

// Where each of the group's files goes: under site/ for a public group,
// under preview/site/ otherwise. { report: '/abs/.../data/latest-va.json', ... }
export function outPaths(root, group) {
  const base = group.public === true ? path.join(root, 'site') : path.join(root, 'preview', 'site');
  return Object.fromEntries(Object.entries(group.files || {}).map(([k, rel]) => [k, path.join(base, rel)]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pi = process.argv.indexOf('--path');
  if (process.argv.includes('--public')) {
    for (const g of listGroups(root)) if (g.public === true) console.log(g.id);
  } else if (pi > 0) {
    // node src/groups.mjs --path <group> <file>: where that file of the
    // group goes, relative to the repository (for the workflows).
    const [gid, file] = process.argv.slice(pi + 1);
    const p = outPaths(root, loadGroup(root, gid).group)[file];
    if (!p) { console.error(`Group ${gid} has no file "${file}".`); process.exit(2); }
    console.log(path.relative(root, p));
  } else {
    for (const g of listGroups(root)) console.log(`${g.id}\t${g.public === true ? 'public' : 'preview only'}\t${g.name}`);
  }
}

// The parts of the Bay the page knows, from data/regions.json (written by
// the daily job from the public groups: src/run.mjs regionsIndex). Each
// group is one state's dataset (its report, places, ratings, forecast and
// chart), shown one at a time. Without the file the page is Maryland's,
// exactly as before the file existed.
//
// The map, the Report and the warnings all name a part of the Bay and its
// agency from here, never from names written into the page.

// Maryland, as data/regions.json lists it (the page's names, unchanged).
export const MD_DEFAULT = {
  format: 'nvr-bay-regions/1',
  groups: [{
    id: 'md', name: 'Maryland Bay and tidal Potomac', default_region: 'middle',
    files: { report: 'data/latest.json', places: 'map/places.json', ratings: 'map/ratings', rules: 'map/rules', forecast: 'map/fc', tiles: 'map/bay.pmtiles', water: 'map/water.png', water_fill: 'map/water-fill.png', labels: 'map/labels.json', zones: 'map/marine-zones.json' },
    map: { first_view: [[-77.35, 37.9], [-75.85, 39.62]], max_bounds: [[-78.2, 37.4], [-75.0, 40.1]], places_box: [-77.4, 37.88, -75.8, 39.65] },
    regions: [
      { id: 'upper', name: 'Upper Bay', short: 'Upper', agency: 'md-dnr' },
      { id: 'middle', name: 'Middle Bay', short: 'Middle', agency: 'md-dnr' },
      { id: 'lower', name: 'Lower Bay', short: 'Lower', agency: 'md-dnr' },
      { id: 'potomac', name: 'Tidal Potomac', short: 'Potomac', agency: 'prfc' },
    ],
  }],
  agencies: {
    'md-dnr': { name: 'Maryland DNR', link: 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx' },
    prfc: { name: 'PRFC', full_name: 'Potomac River Fisheries Commission', link: 'https://prfc.us/fishing_potomac.html' },
  },
};

let IDX = MD_DEFAULT;
const byRegion = new Map(), byGroup = new Map();
function index(idx) {
  IDX = idx; byRegion.clear(); byGroup.clear();
  for (const g of idx.groups) { byGroup.set(g.id, g); for (const r of g.regions) byRegion.set(r.id, { ...r, group: g.id }); }
}
index(MD_DEFAULT);

// A file that does not hold at least one group with its parts is not used.
const valid = x => x && Array.isArray(x.groups) && x.groups.length && x.groups.every(g => g && g.id && g.files && Array.isArray(g.regions) && g.regions.length);
export function setRegions(idx) {
  if (!valid(idx)) idx = MD_DEFAULT;
  // A group's own file may leave out an agency Maryland's names need.
  index({ ...idx, agencies: { ...MD_DEFAULT.agencies, ...(idx.agencies || {}) } });
  return IDX;
}
// The page's list, from `url` (relative to the page); Maryland's when it is
// missing or cannot be read.
export async function loadRegions(url) {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    return setRegions(r.ok ? await r.json() : null);
  } catch { return setRegions(null); }
}

export const regionsIndex = () => IDX;
export const groups = () => IDX.groups;
export const groupById = id => byGroup.get(id) || null;
export const firstGroup = () => IDX.groups[0];
// Every part of the Bay, Maryland's four first, in the file's order.
export const allRegions = () => IDX.groups.flatMap(g => g.regions.map(r => ({ ...r, group: g.id })));
export const regionInfo = id => byRegion.get(id) || null;
export const regionName = id => byRegion.get(id)?.name;
export const regionShort = id => byRegion.get(id)?.short || byRegion.get(id)?.name;
export const groupOf = id => byRegion.get(id)?.group || null;
// A part of the Bay's agency. A rating's own season key may name another
// agency for a place ("potomac@vmrc": a Tidal Potomac place in Virginia
// water, src/hotmap.mjs D8b).
export function agencyOf(key) {
  if (!key) return null;
  const at = String(key).indexOf('@');
  return at > 0 ? String(key).slice(at + 1) : byRegion.get(key)?.agency || null;
}
export const agencyInfo = id => IDX.agencies?.[id] || null;
export const agencyName = id => agencyInfo(id)?.name || null;
export const agencyLink = id => agencyInfo(id)?.link || null;
export const possessive = id => (agencyName(id) ? `${agencyName(id)}\u2019s` : null);
// Every agency the list knows, longest name first (for finding one in a line).
export const agencyIds = () => Object.keys(IDX.agencies || {}).sort((a, b) => (agencyName(b) || '').length - (agencyName(a) || '').length);
// The agency a line of words names, if any.
export function agencyIn(line) {
  for (const id of agencyIds()) { const n = agencyName(id); if (n && String(line || '').includes(n)) return id; }
  return null;
}
// [west, south, east, north] holds [lon, lat].
export const inBox = (b, lon, lat) => Array.isArray(b) && b.length === 4 && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];

import fs from 'node:fs';
import path from 'node:path';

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

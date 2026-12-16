// The How it works page: rules in full, today's source health and credits,
// read from the same files the map uses. Inside the store page (?embed=store)
// every link stays inside the store page or opens the official source.
const $ = s => document.querySelector(s);
const h = (tag, ...kids) => { const [n, ...c] = tag.split('.'); const e = document.createElement(n); if (c.length) e.className = c.join(' '); e.append(...kids.flat().filter(k => k != null && k !== false)); return e; };
const a = (href, text) => { const e = h('a', text); e.href = href; e.target = '_blank'; e.rel = 'noopener'; return e; };
const local = (href, text) => { const e = h('a', text); e.href = href; return e; };
const get = u => fetch(u, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(u); return r.json(); });
const EMBED = new URLSearchParams(location.search).get('embed') === 'store';
if (EMBED) $('#back').href = './?embed=store&tour=0';
// Inside the store page, nvrbaits.com is this same page: the footer link
// would only reload the map (red team P20). There it goes back to the map
// with the sign-up open instead, and never to the shop.
if (EMBED) { const f = $('#foot-link'); f.href = './?embed=store&tour=0&join=1'; f.removeAttribute('target'); f.textContent = 'Join the founding 1,000'; }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const REGION = { upper: 'Upper Bay', middle: 'Middle Bay', lower: 'Lower Bay', potomac: 'Tidal Potomac' };
const FACTOR = { temperature: 'Water temperature', seasonal_temp: 'Warmer or cooler water for the season', tide: 'Tide (rising or falling)', salinity: 'Salinity',
  structure: 'Structure', depth: 'Depth', light: 'Light and time of day', wind: 'Wind', waves: 'Waves', river: 'River flow', season: 'Season' };
const SKIP = new Set(['weight', 'basis', 'source', 'link', 'read', 'note', 'sourced']);
const months = m => Array.isArray(m) && m.length === 12 ? 'all year' : (m || []).map(x => MONTHS[x - 1]).join(', ');
const words = k => k.replace(/_/g, ' ');
const isMonths = (k, v) => /months$/.test(k) && Array.isArray(v);
const prim = v => v == null || typeof v !== 'object' || (Array.isArray(v) && v.every(x => x == null || typeof x !== 'object'));
const value = (k, v) => isMonths(k, v) ? months(v) : Array.isArray(v) ? v.join(v.length === 2 && v.every(x => typeof x === 'number') ? ' to ' : ', ') : String(v);
const flat = o => Object.entries(o).filter(([, v]) => !Array.isArray(v) && v && typeof v === 'object' && !('basis' in v) && Object.values(v).every(x => prim(x)));
const basis = f => f.basis === 'source'
  ? h('p.sub', 'Source: ', f.source || '', f.link ? [' ', a(f.link, 'Open the source')] : null, f.read ? ` (read ${f.read})` : null)
  : h('p.sub', 'NVR\u2019s own base setting', f.note ? `: ${f.note}` : '.');
// One rule in plain words: its settings, its basis, and any part of it with
// its own source (for example the drop-off bonus under structure).
function ruleItem(title, f) {
  const plain = Object.entries(f).filter(([k, v]) => !SKIP.has(k) && prim(v)).map(([k, v]) => `${words(k)}: ${value(k, v)}`);
  const groups = flat(f).filter(([k]) => !SKIP.has(k)).map(([k, v]) => `${words(k)}: ${Object.entries(v).map(([x, y]) => `${words(x)} ${value(x, y)}`).join(', ')}`);
  const parts = Object.entries(f).filter(([k, v]) => !SKIP.has(k) && v && typeof v === 'object' && !Array.isArray(v) && 'basis' in v);
  return h('li', h('strong', title), f.weight != null ? ` \u00b7 weight ${f.weight}` : null,
    plain.length || groups.length ? h('p', [...plain, ...groups].join(' \u00b7 ')) : null,
    f.basis ? basis(f) : null, ...(Array.isArray(f.sourced) ? f.sourced.map(basis) : []),
    parts.length ? h('ul.rules-f', ...parts.map(([k, v]) => ruleItem(words(k[0].toUpperCase() + k.slice(1)), v))) : null);
}

const STATUS = { proposed: 'proposed, waiting for both owners\u2019 approval', base: 'base: set by NVR, not yet reviewed' };
const status = s => STATUS[s] || s;
const NEED = { temperature: 'measured water temperature', salinity: 'measured salinity', tide: 'NOAA tide prediction', current: 'NOAA current prediction' };
const WORDN = [['prime', 'Prime'], ['very_good', 'Very good'], ['good', 'Good'], ['fair', 'Fair']];
const WORDL = Object.fromEntries(WORDN);
function rulesCard(r) {
  const factors = [...(r.structure ? [['structure', r.structure]] : []), ...Object.entries(r.factors || {})].map(([k, f]) => ruleItem(FACTOR[k] || words(k[0].toUpperCase() + k.slice(1)), f));
  const gs = r.grade_spread;
  return h('section.card', h('h2', `${r.name} rules`), h('p.sub', `Version ${r.version} \u00b7 ${status(r.status)}${r.updated ? ` \u00b7 updated ${r.updated}` : ''}`),
    r.reviewed_by?.length || r.review_note ? h('p.sub', `${r.reviewed_by?.length ? `Reviewed by ${r.reviewed_by.join(' and ')}. ` : ''}${r.review_note || ''}`) : null,
    r.not_rated_without?.length ? h('p', r.partial
      ? `Needed for a full rating: ${r.not_rated_without.map(k => NEED[k] || words(k)).join(', ')}. Without any one, a place gets a partial rating from the factors it has (nothing missing is filled in): never better than ${WORDL[r.partial.cap] || r.partial.cap} nor than the best place with its full data in the same part of the Bay at that hour (on the whole Bay when that part has none), labelled “Partial”. Places rated on partial data come after every place with its full data.`
      : `Needed to be rated: ${r.not_rated_without.map(k => NEED[k] || words(k)).join(', ')}. Without any one, a place is not rated today.`) : null,
    r.partial ? basis(r.partial) : null,
    r.words ? h('p', `Scale: ${WORDN.map(([k, n]) => `${n} from ${r.words[k]}`).join(', ')}; below ${r.words.fair} is Poor.${gs ? ` By the day\u2019s spread: Prime at most the top ${gs.prime}% of the day\u2019s rated place-hours, Very good the next ${gs.very_good}%, Good the next ${gs.good}%, Fair the next ${gs.fair}%, the rest Poor; a place takes the lower of the two words.` : ''}`) : null,
    gs ? basis(gs) : null,
    // NVR's months, not a legal season (red team P36): outside them the map says "Not rated yet".
    r.in_season ? h('p', `Months NVR rates it: ${months(r.in_season.months)}${r.in_season.peak_months?.length ? `; best ${months(r.in_season.peak_months)}` : ''}.${r.in_season.months.length < 12 ? ' Outside them the map says “Not rated yet”; this is NVR’s setting, not a closed season.' : ''}`) : null,
    r.in_season ? basis(r.in_season) : null,
    r.regions ? h('p', `Rated in: ${r.regions.map(x => REGION[x] || x).join(', ')}.`) : null,
    r.page_link ? h('p', a(r.page_link.link, r.page_link.text)) : null,
    h('ul.rules-f', ...factors),
    h('p', local('#rules-top', 'Back to all species')));
}

Promise.all([get('ratings/index.json'), get('../data/latest.json'), get('places.json')]).then(([index, report, places]) => {
  $('#rules').replaceChildren(...index.species.map(s => h('li', local(`#rules-${s.species}`, s.name), ` · version ${s.rules_version} (${status(s.rules_status)})`)));
  get('rules/conditions.json').then(c => {
    const w = c?.strong_wind; if (!w) return;
    const g = c.gusts, v = c.waves;
    $('#conditions').replaceChildren(h('h3', 'Wind, waves and warnings beside a rating'),
      h('p', `Each is the place\u2019s own hourly forecast for the hour shown. Version ${c.version} \u00b7 ${status(c.status)}${c.reviewed_by?.length ? `, reviewed by ${c.reviewed_by.join(' and ')}` : ''}${c.note ? ` (${c.note})` : ''}. None of them changes a rating.`),
      h('ul.rules-f',
        h('li', h('strong', `\u201cStrong wind\u201d: wind ${w.wind_kn} kn or more`), basis(w)),
        g ? h('li', h('strong', `\u201cGusts\u201d: gusts ${g.gust_kn} kn or more`), basis(g)) : null,
        v ? h('li', h('strong', `\u201cWaves ${v.waves_ft} ft+\u201d: waves ${v.waves_ft} ft or more`), basis(v)) : null));
  }).catch(() => {});
  $('#sources').replaceChildren(
    h('ul', ...report.health.map(x => h('li', `${x.name}: ${x.ok} reporting, ${x.failed} not${x.notes?.length ? ` (${x.notes.join('; ')})` : ''}`))),
    h('p.sub', 'Places: ', ...places.sources.flatMap((s, n) => [n ? ' · ' : '', a(s.link, s.name)])));
  $('#credits').textContent = report.credits;
  return Promise.all(index.species.map(s => get(`rules/${s.species}.json`).then(r => { const c = rulesCard(r); c.id = `rules-${s.species}`; return c; }).catch(() => null)));
}).then(cards => {
  if (!cards) return;
  $('#rules-full').replaceChildren(...cards.filter(Boolean));
  const id = location.hash.slice(1);
  if (id) document.getElementById(id === 'rules' ? 'rules-top' : id)?.scrollIntoView();
}).catch(() => { $('#sources').replaceChildren(h('p.sub', 'Could not be loaded. Try again with a signal.')); });

// The NVR Hot Map page. It shows ratings the daily job already worked out
// (ratings/<species>.json) and explains each one with the same scoring code
// (score.js). Every measured number comes from the day's report
// (../data/latest.json) with its station, time and distance; nothing here
// estimates or fills in a value.
import { scoreAt, explain, grade, gradeAt, WORD_LABEL, PILLS, TEMP_NOTE, lacksTemperature, bestWindow, peakOf, hourCaps, capFor, capsFor, readingFor, contextFrom, partialText, conditionFlags } from './score.js';
import { regionCards, seasonParts, seasonByDay, seasonLine, dnrReportCard, waterParts, chart, alertCards, reportWhen, levelLine, riversOf, nwsLink, keepPlace } from '../app.js';
import { measured, measuredText, measuredEl, refreshAges, mark, withAges, plainAges, alertsInForce, alertArea, alertUntil, alertGroups, groupArea, warnBar, warningsHere, regionView, partName, updateLine, LATE, runName } from '../when.js';
import { createForecast, FC_LAYERS, compass } from './forecast.js';
import { livePath, loadLive, withLive, headerLine, alertsLabel, worksAgainst, notReportingLine, LIVE_WAIT } from '../live.js';
import { compareBy } from './order.js';
import { withTerms, initGlossary } from '../glossary.js';
import { WATER, WATER_FILL } from './water.js';
import { setWater, waterImage } from './watermask.js';
import { createHotGl, HEAT_FADE_ZOOMS } from './hotgl.js';
import { createQuality } from './quality.js';
import { createImagery, IMG_SOURCES } from './imagery.js';
import { moveTo as camMove, nudge as camNudge } from './camera.js';
import { createXfade, tilesLoaded, XFADE } from './xfade.js';
import { createIntro, openingCamera } from './intro.js';
import { createSheetFx } from './sheetfx.js';
import { createMotion } from './motion.js';
import { loadSpots, spotsLine } from './spots.js';
import { loadRegions, groups as allGroups, groupById, groupOf, firstGroup, allRegions, regionName, regionShort, agencyOf, agencyName, possessive, inBox } from '../regions.js';

const TZ = 'America/New_York';
// On nvrbaits.com the map runs inside the store's page with ?embed=store: the
// sign-up hands the email to the store's own form.
const QS = new URLSearchParams(location.search);
const EMBED = QS.get('embed') === 'store';
// The map opens with the wave forecast and the Hot Map (gold heat, zone glow
// and spot dots) on together, on first and return visits (Corey, 15 Dec 2026,
// replacing the 13 Dec "waves first, heat hidden"). A visitor who turns
// either off is remembered (below). ?waves=0 opens without the waves (links
// and tests).
const WAVES_FIRST = QS.get('waves') !== '0';
// The hash forms the store's page passes on (#spot=..., #species=...), and
// visitors from a social link: ?from=social on the map's own address, or
// #from=social / #species=...&from=social through nvrbaits.com.
const HASH = new URLSearchParams(location.hash.slice(1));
const FROM_SOCIAL = QS.get('from') === 'social' || HASH.get('from') === 'social';
if (EMBED) { document.body.classList.add('embed'); const al = document.getElementById('about-link'); if (al) al.href = 'about.html?embed=store'; }
// Inside the store page nvrbaits.com is this same page, so the footer link
// would only reload the map (red team P20). There it becomes the sign-up
// button instead; it never points at the shop. On the map's own address it
// stays a plain link to nvrbaits.com.
if (EMBED) { const fl = document.getElementById('foot-link'); if (fl) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn-line'; b.setAttribute('data-join', ''); b.id = 'foot-link'; b.textContent = 'Join The First 1,000'; fl.replaceWith(b); } }
// How many of The First 1,000 spots are open (spots.json, written by the
// scheduled job): asked for at once, shown when it arrives (Corey, 18 Dec 2026).
const firstSpotsP = loadSpots();
const $ = s => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
};
// Pressed states (UI polish, stage 3): Safari on iPhone shows a control's
// pressed look on a tap only when the page listens for touches. This listens
// and does nothing else.
document.addEventListener('touchstart', () => {}, { passive: true });
const FMTTIME_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const fmtTime = iso => FMTTIME_F.format(new Date(iso)).toLowerCase().replace(':00', '');
const FMTDAY_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const fmtDay = iso => FMTDAY_F.format(new Date(iso));
const FMTDATE_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
const fmtDate = iso => FMTDATE_F.format(new Date(iso));
const mdToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
// A measured time with its age, kept current while the page is open.
const whenEl = t => measuredEl(h, t);
// "6–9 am", "11 am–2 pm".
const span2 = (a, b) => { const x = fmtTime(a), y = fmtTime(b); return x.slice(-3) === y.slice(-3) ? `${x.slice(0, -3)}–${y}` : `${x}–${y}`; };
const HOUR_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
const mdHour = t => Number(HOUR_F.format(new Date(t))) % 24;
const TYPE = { bridge: 'Bridge', reef: 'Artificial reef', ground: 'Fishing ground', shoal: 'Shoal', point: 'Point', creek: 'Creek mouth' };
// Each part of the Bay's name and chip label, from data/regions.json
// (../regions.js; Maryland's four when the file is missing).
const REGION = new Proxy({}, { get: (_, id) => (typeof id === 'string' ? regionName(id) : undefined) });
const SHORT = new Proxy({}, { get: (_, id) => (typeof id === 'string' ? regionShort(id) : undefined) });
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
// Quality tier for this visit (quality.js): high gets the upgraded visuals,
// standard the map as it was. The satellite picture follows it (imagery.js).
const QUALITY = createQuality();
const imagery = createImagery({ getMap: () => map, quality: QUALITY });
// A visual of the high tier whose code is loaded only on High, once the first
// view has loaded and the tier is settled (flag: its quality.js flag): the
// first load and the standard tier download none of it. Until then it
// answers as off, and the background chosen is passed on when it arrives.
function highOnly(flag, load, off) {
  let mod = null, b = null;
  return {
    start() {
      map.once('idle', () => QUALITY.settled().then(() => {
        if (!QUALITY.on(flag)) return;
        // Its own start waits for the map's next idle: a repaint brings one.
        load().then(m => { mod = m; if (b) mod.applyBase(b); mod.start(); map?.triggerRepaint(); }).catch(() => {});
      }));
    },
    applyBase(x) { b = x; mod?.applyBase(x); },
    // A forecast colour or the heat came on or went off (the seafloor dims under them).
    forecast() { mod?.forecast?.(); },
    state: () => (mod ? mod.state() : { want: QUALITY.on(flag), base: b, ...off() }),
  };
}
// Depth-shaded water on the high tier (depth.js), from our own tiles of NOAA's
// BlueTopo (tools/depth/build-depth.py), over the Bay and the tidal Potomac.
const depthShade = highOnly('depth', () => import('./depth.js').then(({ createDepth }) =>
  createDepth({ getMap: () => map, quality: QUALITY, url: `pmtiles://${new URL('depth.pmtiles', location.href).href}` })), () => ({ state: 'off' }));
// A crisp shoreline over the satellite on the high tier (shore.js): each
// group's coarse chart water drawn sharp, and its fill taken back from the
// land. Every group with its fill on the map is listed, with whether its
// charts are there too: only those get the sharp water, and the others'
// fills leave their water to them where the fills overlap.
const shoreGroups = () => allGroups().filter(g => map?.getSource(`waterfill${SUF(g)}`)).map(g => ({
  id: g.id, suf: SUF(g), tiles: g.files.tiles ? new URL(gfile('tiles', g), location.href).href : null, charts: !!(g.files.tiles && map.getSource(`bay${SUF(g)}`)) }));
const shore = highOnly('shore', () => import('./shore.js').then(({ createShore }) => createShore({ getMap: () => map, quality: QUALITY, groups: shoreGroups })),
  () => ({ groups: {}, failed: [], settled: true, fills: Object.fromEntries(shoreGroups().map(g => [g.suf, map.getSource(`waterfill${g.suf}`).url.split('/').pop()])) }));
// The sculpted seafloor on the high tier (seafloor.js): NOAA's BlueTopo, lit
// in Blender and cut into our own tiles (tools/relief/build-relief.py), listed
// in seafloor/seafloor.json. It goes over the depth shading and under the
// contours, and dims once a forecast colour is drawn (the forecast tells it
// through colourChanged, and barChanged when it goes off), so the forecast's
// colours still read. Under the gold heat, zoomed out, it dims the same way
// where the heat is full and comes back to full as the heat fades out
// (heatOn and HEAT_FADE_ZOOMS; seafloor.forecast() is called when the heat's
// points or switch change), so the gold reads as gold. A forecast that cannot
// be drawn leaves it at the level it has without a forecast: full, or the
// heat's ramp on the zoom while the heat is drawn.
const forecastOn = () => !!fc.drawn?.();
const seafloor = highOnly('seafloor', () => import('./seafloor.js').then(({ createSeafloor }) =>
  createSeafloor({ getMap: () => map, quality: QUALITY, manifestUrl: new URL('seafloor/seafloor.json', location.href).href, forecastOn,
    heatOn: () => hot.heatDrawn(), heatZooms: HEAT_FADE_ZOOMS })), () => ({ state: 'off' }));
// What the visitor was looking at, kept on this device between visits (red
// team P12): the hour they chose (only while it is still ahead), the open
// spot, the layers and the Hot Map switch, and the map's position and zoom.
// The background has its own key (nvr-hot-base). `saved` is how it was when
// the page opened; saveView() keeps it up to date while the page is open.
const VIEW_KEY = 'nvr-hot-view';
const saved = (v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}))(store.get(VIEW_KEY, {}));
const saveView = part => store.set(VIEW_KEY, { ...store.get(VIEW_KEY, {}), ...part });
let viewTracked = false; // set once the saved view has been put back
// A shared spot link opens on that spot, as it was sent: the saved spot,
// hour and map position wait for the next ordinary visit.
const LINK_SPOT = !!HASH.get('spot');
// A forecast table link (#fc=buoy:<id> or #fc=<lat>,<lon>) opens that
// table, as sent, the same way.
const parseFcLink = v => {
  if (!v) return null;
  let m = /^buoy:([A-Za-z0-9]{3,8})$/.exec(v);
  if (m) return { kind: 'buoy', id: m[1] };
  m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(v);
  if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) return { kind: 'point', lat: +m[1], lon: +m[2] };
  return null;
};
const LINK_FC = parseFcLink(HASH.get('fc'));

// `report` is what the page shows: the update's report with the hourly
// light file's readings and warnings in place when that file is for the
// same update (owners, 18 Dec 2026: live.js withLive). `rated` is the
// update's own report, which the ratings were made from: every explanation
// of a rating reads it, so a reason never names a reading the rating did
// not use. A newer reading that works against a rating is a note beside
// the grade (sinceNote), never a change to it.
let rated = null;
let places, index, report, rules, R, map, hour = null, selected = null, species = store.get('nvr-hot-species', 'striped-bass');
// The panel: which tab is open (remembered on this phone), the part of the
// Bay chosen with the chips ('all' = no filter), what is open in context (a
// spot, a station, or the sign-up), and which Conditions card is open.
// Set while the bottom sheet changes the map's size: a camera move waits
// for it (setSheet, flyNear).
let sheetWait = null;
let tab = store.get('nvr-hot-tab', 'spots'), region = store.get('nvr-hot-region', 'all'), ctx = null, cond = null, showAll = false;
const TABS = ['spots', 'conditions', 'report', 'about'];
if (!TABS.includes(tab)) tab = 'spots';
const mine = new Set(store.get('nvr-hot-mine', []));
// Ratings and rules kept while the page is open, by group and species.
const cache = { ratings: {}, rules: {} };
// The group shown (one state's dataset at a time: data/regions.json), and
// its files as the page asks for them: a group's paths are under site/, and
// this page is site/map/.
let GROUP = null;
const sitePath = p => (String(p).startsWith('map/') ? String(p).slice(4) : `../${p}`);
const gfile = (k, g = GROUP) => sitePath(g.files[k]);
// Every group takes a place's marine zone by the same 5-mile rule (zoneOf).
// A place beyond it is said to have no zone: Maryland's card words it as
// always; every other group's card says no marine warnings are issued there.
const strictZones = (g = GROUP) => !!g && g.id !== 'md';
// Map layer and source ids per group: Maryland's as always ("bay",
// "deep4"), another group's with its id after ("bay-va", "deep4-va").
const SUF = g => (g.id === 'md' ? '' : `-${g.id}`);
const ALLG = ids => ids.flatMap(id => allGroups().map(g => `${id}${SUF(g)}`));
// The map may be moved over every listed group's limits. Another group's
// are widened (half a degree west and north, a degree to the south) so a
// part of the Bay at its edge can still be framed above the sheet on a
// phone (fitRegion); Maryland's are as always. Never to the east: the box
// round all the groups would then reach past Maryland's eastern edge north
// of the other group, over ocean no water picture covers, and the
// satellite picture has nothing there (Corey, 18 Dec 2026: dark squares
// off Cape May).
const groupLimits = g => g.map?.max_bounds && (g.id === 'md' ? g.map.max_bounds : [[g.map.max_bounds[0][0] - 0.5, g.map.max_bounds[0][1] - 1], [g.map.max_bounds[1][0], g.map.max_bounds[1][1] + 0.5]]);
const MAX_BOUNDS = () => { const b = allGroups().map(groupLimits).filter(Boolean); return b.length ? [[Math.min(...b.map(x => x[0][0])), Math.min(...b.map(x => x[0][1]))], [Math.max(...b.map(x => x[1][0])), Math.max(...b.map(x => x[1][1]))]] : [[-78.2, 37.4], [-75.0, 40.1]]; };
// Where a group's map opens (and "All" fits).
const groupView = (g = GROUP) => g?.map?.first_view || [[-77.35, 37.9], [-75.85, 39.62]];
// The group's water outline (water.png) and its fill over the satellite
// picture (water-fill.png): Maryland's from water.js, another group's from
// its own water-<group>.js beside its pictures.
let GW = { water: WATER, fill: WATER_FILL };
async function groupWater(g) {
  const png = g.files.water;
  if (!png || g.id === 'md' || /(^|\/)water\.png$/.test(png)) return { water: WATER, fill: WATER_FILL };
  const mod = await import(new URL(gfile('water', g).replace(/\.png$/, '.js'), location.href).href);
  return { water: mod.WATER, fill: mod.WATER_FILL };
}
// A #region=<id> (or ?region=<id>) link opens on that part of the Bay.
const LINK_REGION = HASH.get('region') || QS.get('region') || null;
let stale = null; // set when a copy saved on this phone is shown
let firstNote = null; // set when striped bass are not rated today, to say why

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (res.headers.get('x-nvr-cached')) stale = res.headers.get('x-nvr-cached');
  return res.json();
}

const byId = new WeakMap();
const indexOf = list => { if (!byId.has(list)) byId.set(list, new Map(list.map(x => [x.id, x]))); return byId.get(list); };
const placeById = id => indexOf(places.spots).get(id);
const rateById = id => indexOf(R.spots).get(id);
const stationReading = (ref, kind) => readingFor(rated || report, ref, kind);
const YMD_F = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const dayAtMemo = new Map();
const dayAt = i => { const k = R.hours[i]; if (!dayAtMemo.has(k)) dayAtMemo.set(k, YMD_F.format(new Date(k))); return dayAtMemo.get(k); };
const ctxFor = (p, rs, i) => contextFrom(rated || report, R, p, rs, dayAt(i));
// The word for a score at hour i: the lower of what the score earns on the
// rules' thresholds and where it falls in that day's spread (score.js
// grade). Every word, colour and pill on the page comes from here.
const cutAt = i => R.cuts?.[dayAt(i)] || null;
// A partial rating (Corey, 15 Dec 2026: score.js gradeAt) is held at the
// rules' cap, and never above the best word a place with its full data has
// at that hour in its own part of the Bay, else anywhere on the Bay (capAt,
// score.js hourCaps and capFor: the same code as the build), and labelled
// "Partial" wherever it shows.
const capsOf = new WeakMap();
// A rated place's or zone's part of the Bay: its `rg` in the ratings file,
// else (a file from before 16 Dec 2026) places.json's.
const regionOfRating = x => x?.rg ?? placeById(x?.id)?.region ?? indexOf(places.zones).get(x?.id)?.region ?? null;
const capsNow = () => { if (!capsOf.has(R)) capsOf.set(R, hourCaps(R.spots, R.hours.length, cutAt, rules, 1, regionOfRating)); return capsOf.get(R); };
const capAt = (i, rg = null) => capFor(capsNow(), i, rg);
// `part` is false for a full rating, or the place's part of the Bay (partAt)
// for a partial one, so its word is held at that part's hour cap.
const wordOf = (s, i = hour, part = false) => (s == null ? null : gradeAt(s, rules, cutAt(i), !!part, part ? capAt(i, typeof part === 'string' ? part : null) : null));
// Whether a place (or zone) is rated partially at hour i: its part of the
// Bay when it is (so wordOf caps it there), else false.
const partAt = (x, i = hour) => (i != null && x?.pa?.[i] ? (regionOfRating(x) || true) : false);
// Grade as a number for the map's colours: 5 Prime down to 1 Poor, 0 none.
const gradeNum = (s, i = hour, part = false) => { const w = wordOf(s, i, part); return w ? PILLS[w] : 0; };
// Five pills for Prime, four Very good, three Good, two Fair, one Poor.
function meter(s, i = hour, part = false) { const w = wordOf(s, i, part), n = w ? PILLS[w] : 0; return h('span.meter', { 'aria-hidden': 'true', 'data-pills': String(n) }, ...[1, 2, 3, 4, 5].map(k => h(`i${k <= n ? '.on' : ''}`))); }
const wordTag = (s, i = hour, part = false) => { const w = wordOf(s, i, part); return h(`span.word.${w || 'none'}${w && part ? '.partial' : ''}`, w ? WORD_LABEL[w] : notYetAt(i) ? NOT_YET : 'Not rated', w && part ? h('span.pt', ' · Partial') : null); };

// Months a species is rated in are NVR's own setting (its judgement, or
// when DNR says the fish are in the Bay), not a legal season: no rules file
// sets a closed season (red team P36: Maryland sets none for snakehead).
// So outside those months the page says "Not rated yet" and why, never
// "out of season". Striped bass follow DNR's season calendar instead.
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fishName = n => { const s = String(n || '').replace(/\s*\(.*\)$/, ''); return /^(Spanish|Atlantic)\b/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1); };
const monthSpan = ms => { const m = [...ms].sort((a, b) => a - b); return m.every((x, k) => !k || x === m[k - 1] + 1) && m.length > 1 ? `${MONTH[m[0] - 1]} to ${MONTH[m[m.length - 1] - 1]}` : m.map(x => MONTH[x - 1]).join(', '); };
function notYetWhy(name, day, months) {
  const m = Number(String(day).slice(5, 7));
  return `NVR doesn\u2019t rate ${fishName(name)} in ${MONTH[m - 1]}${months?.length ? `; its rules cover ${monthSpan(months)}` : ''}.`;
}
const NOT_YET = 'Not rated yet';
const notYetAt = i => i != null && R.gate[dayAt(i)] && !R.gate[dayAt(i)].in_season;
const notYetText = i => `${NOT_YET}: ${notYetWhy(rules.name, dayAt(i), rules.in_season?.months)}`;

// The striped bass line for a day and part of the Bay, from the one source
// the Report reads too (the ratings index's `season`, red team P35); the
// species' own gate where the index has none.
// `key` is a place's season key: its rating's `sa` where it has one (a
// Tidal Potomac place in Virginia water follows VMRC: "potomac@vmrc",
// src/hotmap.mjs), else its part of the Bay.
function seasonGate(d, key) {
  const g = R?.gate[d]?.regions[key];
  if (!g?.link) return g;
  return seasonByDay(report, index)?.[d]?.[key] || g;
}
const seasonKey = p => rateById(p.id)?.sa || p.region;
// Why a place has no rating at this hour, in plain words.
function gateReason(p, i) {
  const day = dayAt(i);
  const g = R.gate[day];
  if (!g) return null;
  if (!g.in_season) return notYetText(i);
  const rg = seasonGate(day, seasonKey(p));
  if (rg && rg.status !== 'open' && rg.status !== 'catch-and-release') return rg.line;
  return null;
}

// Why a place has no measured water temperature (red team P38): when the
// only readings close enough were set aside because they disagree with a
// neighbouring station's (src/hotmap.mjs readingStations), say exactly
// that, with the readings and their times, rather than "no measured water
// temperature within 15 miles". The rule and the data are unchanged.
const TEMP_LACK = /^measured water temperature within [\d.]+ miles$/;
function asideTemps(p) {
  const max = rules.factors?.temperature?.max_miles, seen = new Map();
  if (!max || !report) return [];
  for (const r of (rated || report).regions) for (const st of r.stations) {
    const v = st.readings?.water_temperature;
    if (st.lat == null || !v?.ok || !v.disagrees || seen.has(st.id)) continue;
    const d = miles(p, st);
    if (d <= max) seen.set(st.id, { name: st.name, value: v.value, at: v.at, d, other: /^differs from (.+?) by /.exec(v.disagrees)?.[1] || null });
  }
  return [...seen.values()].sort((a, b) => a.d - b.d);
}
function notRatedText(p, rs) {
  const nr = rs?.nr;
  if (!lacksTemperature(nr)) return nr;
  const a = asideTemps(p);
  if (!a.length) return nr;
  const rest = nr.replace(/^no /, '').split(' and no ').filter(x => !TEMP_LACK.test(x));
  const [x] = a, y = a.find(z => z.name === x.other);
  const r = z => `${z.name}'s ${z.value.toFixed(1)}°F (${mark(z.at)})`;
  const why = y ? `${r(x)} and ${r(y)} were set aside: they disagree with each other` : `${r(x)} was set aside: it disagrees with ${x.other ? `${x.other}'s reading` : 'a neighbouring station\'s reading'}`;
  return rest.length ? `no ${rest.join(' and no ')}; ${why}` : why;
}

// ---------- the map ----------
// Colours by rating word: each place and zone carries its word as a number
// (`g`: 5 Prime, 4 Very good, 3 Good, 2 Fair, 1 Poor), worked out by
// wordOf, so the map's gold is always the same word as the lists.
const COLORS = ['step', ['get', 'g'], '#3a3a3a', 2, '#6b5418', 3, '#b8860b', 4, '#ebb92a', 5, '#fff1b8'];
// The spot dots on High (Stage 4, flag marks). On Standard they pop: the
// named places (big) at zoom 8.5, the 'spot' layer's minzoom; the day's top
// spots (spot-fc) go at 10.5, its maxzoom; the other places come in at 11.
// (Their opacity steps at 10.5, but MapLibre works out paint that reads both
// the zoom and the place at whole zooms only, so they show from 11.)
// On High each fades over a quarter of a zoom instead, on the side where it
// shows, so no dot is drawn at a zoom where Standard draws none, and at rest
// the dots look as before. The layers' zoom range, filters and taps stay.
// For the opacity to follow the zoom exactly, it may not read the place: a
// partial rating's 75% goes into its colour instead (the same look, to
// within one step of 255).
const FADE_Z = 0.25;
const rgba = (hex, a) => `rgba(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(',')},${a})`;
const COLORS_PA = COLORS.map(x => (typeof x === 'string' && x[0] === '#' ? rgba(x, 0.75) : x));
const IS_PA = ['==', ['get', 'pa'], 1], CLEAR = 'rgba(0,0,0,0)';
// The other places at 11: clear at zoom 11, full a tenth of a zoom later and
// 99.7% at 11.25. This paint reads the place, so MapLibre works it out at
// whole zooms and blends in between on this curve (a base this small rises
// at once and then holds); from 12 it is the plain colour.
const NB_BASE = 1e-10;
const nbIn = v => ['interpolate', ['exponential', NB_BASE], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], v, CLEAR], 12, v];
const ramp = (z0, a, z1, b) => ['interpolate', ['linear'], ['zoom'], z0, a, z1, b];
const SPOT_HIGH = {
  spot: {
    'circle-color': nbIn(['case', ['==', ['get', 'rated'], 1], ['case', IS_PA, COLORS_PA, COLORS], '#000']),
    'circle-stroke-color': nbIn(['case', ['==', ['get', 'mine'], 1], '#fff', IS_PA, '#9a9a9a', ['==', ['get', 'rated'], 1], '#000', '#6a6a6a']),
    'circle-opacity': ramp(8.5, 0, 8.5 + FADE_Z, 1),
    'circle-stroke-opacity': ramp(8.5, 0, 8.5 + FADE_Z, 1),
  },
  'spot-fc': {
    'circle-color': ['case', IS_PA, COLORS_PA, COLORS],
    'circle-opacity': ramp(10.5 - FADE_Z, 1, 10.5, 0),
    'circle-stroke-opacity': ramp(10.5 - FADE_Z, 1, 10.5, 0),
  },
};
// Standard's paint, read from the layers as they were added, so a step
// down puts back exactly what was there.
let spotStd = null, spotHigh = false;
function spotPaint() {
  if (!map?.getLayer?.('spot') || !map.getLayer('spot-fc')) return;
  const on = marksFx();
  if (on === spotHigh) return;
  spotStd ||= Object.fromEntries(Object.entries(SPOT_HIGH).map(([id, p]) => [id, Object.fromEntries(Object.keys(p).map(k => [k, structuredClone(map.getPaintProperty(id, k))]))]));
  spotHigh = on;
  for (const [id, p] of Object.entries(on ? SPOT_HIGH : spotStd)) for (const [k, v] of Object.entries(p)) {
    // At once: MapLibre's own 300 ms would hold the old paint until it ends.
    map.setPaintProperty(id, `${k}-transition`, { duration: 0, delay: 0 });
    map.setPaintProperty(id, k, v);
  }
  // Back to Standard: the zero transitions are cleared once MapLibre has
  // drawn the restore with them. Cleared at once, it read its own 300 ms
  // instead, and the top spots' rings faded back in. A step down can come
  // in the middle of a frame (the moving watch, the streaks), and that
  // frame's end does not count: they are cleared at the end of the frame
  // after it. Not if High's paint came back meanwhile.
  if (!on) {
    let n = 0;
    const clear = () => {
      if (spotHigh) return;
      if (++n < 2) { map.once('render', clear); map.triggerRepaint(); return; }
      for (const [id, p] of Object.entries(spotStd)) for (const k of Object.keys(p)) map.setPaintProperty(id, `${k}-transition`, undefined);
    };
    map.once('render', clear);
  }
}
// The top spots for the hour shown, as small dots over a forecast layer.
const TOP_DOTS = 25;
function spotsGeo() {
  const byId = new Map(R.spots.map(s => [s.id, s]));
  // Every place with its full data before any partial one, then the word, then the score (score.js rankKey).
  const rk = s => [partAt(s) ? 0 : 1, gradeNum(s.sc[hour], hour, partAt(s)), s.sc[hour]];
  const top = new Set(R.spots.filter(s => s.sc[hour] != null).map(s => [s, rk(s)]).sort(([a, x], [b, y]) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || (a.id < b.id ? -1 : 1)).slice(0, TOP_DOTS).map(([s]) => s.id));
  return { type: 'FeatureCollection', features: places.spots.map((p, n) => {
    const r = byId.get(p.id), s = r?.sc[hour];
    return { type: 'Feature', id: n, geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { id: p.id, type: p.type, rated: s != null ? 1 : 0, s: s ?? 0, g: gradeNum(s ?? null, hour, partAt(r)), pa: s != null && partAt(r) ? 1 : 0, big: ['bridge', 'reef', 'ground', 'shoal'].includes(p.type) ? 1 : 0, mine: mine.has(p.id) ? 1 : 0, top: top.has(p.id) ? 1 : 0 } };
  }) };
}
function zonesGeo() {
  const byId = new Map(R.zones.map(z => [z.id, z]));
  return { type: 'FeatureCollection', features: places.zones.map((z, n) => ({ type: 'Feature', id: n, geometry: z.geometry, properties: { id: z.id, s: byId.get(z.id)?.sc[hour] ?? 0, g: gradeNum(byId.get(z.id)?.sc[hour] ?? null, hour, partAt(byId.get(z.id))), pa: partAt(byId.get(z.id)) ? 1 : 0, rated: byId.get(z.id)?.sc[hour] != null ? 1 : 0 } })) };
}
// Where each station is: the report's own position, or the configured one
// (ratings/stations.json) for a buoy the report was built without.
let POS = {};
const posOf = s => (s.lat != null ? { lat: s.lat, lon: s.lon } : POS[s.id] || null);
function allStations() {
  const seen = new Map();
  for (const g of report.regions) for (const s of g.stations) if (!seen.has(s.id) && posOf(s)) seen.set(s.id, s);
  return [...seen.values()];
}
function stationsGeo() {
  const f = [];
  for (const s of allStations()) {
    const { lat, lon } = posOf(s);
    const kinds = Object.entries(s.readings || {});
    f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {
      id: s.id, ok: kinds.some(([, v]) => v.ok) ? 1 : 0, buoy: s.source === 'ndbc' ? 1 : 0,
      water_temperature: s.readings.water_temperature?.ok ? 1 : s.readings.water_temperature ? 0 : -1,
      salinity: s.readings.salinity?.ok ? 1 : s.readings.salinity ? 0 : -1,
      wind: s.readings.wind?.ok ? 1 : s.readings.wind ? 0 : -1,
      waves: s.readings.waves?.ok ? 1 : s.readings.waves ? 0 : -1 } });
  }
  return { type: 'FeatureCollection', features: f };
}
function predGeo(kind) {
  const seen = new Map();
  for (const p of places.spots) {
    const st = kind === 'tide' ? p.tide_station : p.current_station;
    if (!st) continue;
    const key = kind === 'tide' ? st.id : `${st.id}:${st.bin}`;
    if (!seen.has(key) && (kind === 'tide' ? R.tide[key] : R.cur[key])) seen.set(key, st);
  }
  return { type: 'FeatureCollection', features: [...seen.entries()].map(([key, st]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [st.lon ?? 0, st.lat ?? 0] }, properties: { key } })).filter(f => f.geometry.coordinates[0]) };
}

// Landmarks people steer by that USGS GNIS names give no label for (red
// team P18). Each label sits at the NOAA chart position of the matching
// place in places.json, never at a position of our own. The Chesapeake Bay
// Bridge is the William P. Lane Jr. Memorial Bridge on NOAA's chart.
const LANDMARKS = [['william-p-lane-jr-memorial-bridge-bridge', 'Bay Bridge', ['Chesapeake Bay Bridge']], ['sandy-point-point-4', 'Sandy Point'], ['thomas-point-point-3', 'Thomas Point'], ['love-point-point', 'Love Point']];
const landmarksGeo = () => ({ type: 'FeatureCollection', features: LANDMARKS.map(([id, name]) => { const p = placeById(id); return p && { type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { name } }; }).filter(Boolean) });
const NAME_TIERS = [['city', 6.5, 12.5, 'Open Sans Bold'], ['river', 9, 11.5, 'Open Sans Italic'], ['water', 8, 12, 'Open Sans Italic'], ['town', 9.5, 11.5, 'Open Sans Regular'], ['island', 11, 11, 'Open Sans Italic'], ['cdp', 11.5, 11, 'Open Sans Regular']];
// Each layer is listed once, under the kind of thing it is (red team P40):
// wind measured at stations and the wind forecast for the whole Bay are two
// different things on the map, so each sits under its own heading, and no
// two rows share a name ("Wind forecast", "Wind at stations").
const LAYERS = [
  { id: 'water_temperature', label: 'Water temperature', group: 'st', on: false },
  { id: 'salinity', label: 'Salinity', group: 'st', on: false },
  { id: 'wind', label: 'Wind at stations', group: 'st', on: false },
  { id: 'waves', label: 'Waves at buoys', group: 'st', on: false },
  { id: 'tide', label: 'Tide predictions', group: 'pred', on: false },
  { id: 'current', label: 'Current predictions', group: 'pred', on: false },
  { id: 'restricted', label: 'Restricted areas', group: 'other', on: false }, // off until switched on (owners, 14 Dec 2026)
  ...FC_LAYERS.map(l => ({ ...l, short: l.label.replace(/ \(moving\)$/, ''), group: 'fc', on: WAVES_FIRST && l.id === 'fc-waves', fc: true })),
];
const LAYER_GROUPS = [['fc', 'Forecast (moving)'], ['st', 'Measured at stations'], ['pred', 'Predictions']];
// The layers the visitor last chose, if any; ?waves=0 still keeps the
// moving layers off.
if (Array.isArray(saved.layers)) for (const l of LAYERS) l.on = saved.layers.includes(l.id) && !(l.fc && !WAVES_FIRST);
// The visitor's choice is saved at once, as chosen; on High, where the
// change may wait for its fade, once more when it is done (it can fail).
const userLayer = (id, on) => {
  const r = fadeLayer(id, on), save = () => saveView({ layers: LAYERS.filter(wantOn).map(l => l.id) });
  save(); if (QUALITY.on('xfade')) Promise.resolve(r).then(save, save);
  return r;
};
// On High a layer the visitor turns on or off fades (xfade.js, Stage 3). A
// forecast layer's picture for the hour is fetched first (at most 1 s), so
// the old picture stays until the new one can be drawn; a later forecast
// choice made meanwhile wins.
const xf = createXfade({ getMap: () => map, enabled: kind => QUALITY.on(kind === 'base' ? 'basefade' : 'xfade') });
// The first load on High: the outline of the water, then the picture, then
// the layers (intro.js).
const intro = createIntro();
// The bottom sheet slides with transforms on High, and the map changes size
// once per move instead of every frame (sheetfx.js, Stage 3).
// At the end of each slide, what was measured while the bottom edge was
// shifted (the room for the buttons and the sign-up bar, the tap card's
// place) is measured again at rest.
const sfx = createSheetFx({ getMap: () => map, stage: $('#stage'), panel: $('#panel'), wrap: $('#mapwrap'), enabled: () => QUALITY.on('sheet') && !wide(), onEnd: () => { jbRoom(); ctlRoom(); placeTapCard(); } });
let inSetSheet = false;
// The page's own parts come and go with opacity and translate on High
// (motion.js, Stage 3): the entrances in map.css, new banners, the rows
// under them.
const motion = createMotion({ enabled: () => QUALITY.on('motion') });
motion.sync();
// Once the rows have glided into place, the tap card and the room for the
// zoom buttons are measured again, at rest.
motion.dock({ box: $('.top-dock'), watch: [$('#banners'), $('#note')], rows: () => [$('.top-dock .tools'), $('.top-dock .keys')].filter(Boolean), onSettle: () => { placeTapCard(); ctlRoom(); requestAnimationFrame(declutter); } });
// Labels and markers that a change under a crossfade adds fade in with it.
const marksIn = fn => () => { motion.fresh($('#mapwrap')); return fn(); };
QUALITY.onChange(() => { xf.finish(); intro.finish(); sfx.finish(); sfx.sync(); motion.sync(); });
// Reduced motion turned on with the page open: a slide under way ends now
// and the sheet goes back to the old way (motion.js listens for itself).
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => { sfx.finish(); sfx.sync(); });
// Stage 4 (flag marks): on High the spot dots, the forecast numbers and the
// station labels fade in and out instead of popping. Never on Standard or
// under reduced motion: there they come and go exactly as before.
// body.fx-marks switches on the label fades in map.css; the dots are below
// (spotPaint) and the numbers in forecast.js.
const marksFx = () => QUALITY.on('marks') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
const marksSync = () => { document.body.classList.toggle('fx-marks', marksFx()); spotPaint(); };
marksSync();
QUALITY.onChange(marksSync);
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', marksSync);
// A layer choice still on its way (High): its tick and the saved view show
// it at once, though the map changes once the fade can start (id -> { on }).
const pend = new Map();
const fcWanted = () => { for (const [k, p] of pend) if (p.on && LAYERS.find(x => x.id === k)?.fc) return k; return null; };
const wantOn = l => (pend.has(l.id) ? pend.get(l.id).on : l.fc && fcWanted() ? false : l.on);
let fcSeq = 0, fcWant = null;
function fadeLayer(id, on) {
  const l = LAYERS.find(x => x.id === id);
  if (!QUALITY.on('xfade') || matchMedia('(prefers-reduced-motion: reduce)').matches) return setLayer(id, on);
  const opt = { kind: 'layer', ms: on ? XFADE.ms : XFADE.off };
  const p = { on };
  pend.set(id, p);
  // One forecast layer at a time: a forecast chosen now replaces any other
  // still on its way.
  if (l?.fc && on) for (const x of LAYERS) if (x.fc && x.id !== id) pend.delete(x.id);
  const clear = () => { if (pend.get(id) === p) pend.delete(id); };
  let r;
  if (!l?.fc) r = xf.crossfade(marksIn(() => setLayer(id, on)), opt);
  else {
    // A forecast switched on waits for its picture (at most 1 s); a later
    // forecast choice, or switching this one off, cancels the wait. Switching
    // off a forecast that is not the one on its way cancels nothing.
    // Switching off a forecast still on its way also switches off the one it
    // was replacing, as on Standard, where the first click already had.
    let me = fcSeq, old = null, po = null;
    if (on) { me = ++fcSeq; fcWant = id; } else if (id === fcWant) {
      me = ++fcSeq; fcWant = null;
      old = LAYERS.find(x => x.fc && x.on && x.id !== id)?.id || null;
      if (old) { po = { on: false }; pend.set(old, po); }
    }
    const pre = on ? Promise.race([fc.preload(id).catch(() => {}), new Promise(res => setTimeout(res, XFADE.hold))]) : null;
    r = Promise.resolve(pre).then(() => {
      if (me !== fcSeq) return null;
      if (fcWant === id) fcWant = null;
      return xf.crossfade(marksIn(() => { const x = setLayer(id, on); if (old) setLayer(old, false); return x; }), opt);
    });
    if (old) { const clearOld = () => { if (pend.get(old) === po) pend.delete(old); }; Promise.resolve(r).then(clearOld, clearOld); }
  }
  Promise.resolve(r).then(clear, clear);
  return r;
}
// The Hot Map switch: the gold heat, zone glow and spot dots, on or off.
let heatOn = saved.heat !== false;

// The map's background and chart layers, in drawing order. A layer on the
// "bay" (chart) or "names" source is drawn once per group on the map, with
// the group's id after its own ("deep4-va" on "bay-va").
const CHART_LAYERS = () => [
  // Land, and everything outside NOAA's charts, is one dark grey, so the
  // edges of the chart sheets do not show. Water is black, a shade
  // lighter where it is shallow (under 6 ft and under 16 ft charted).
  // On the high tier the satellite's ground is the picture's own average colour (imagery.js).
  { id: 'land', type: 'background', paint: { 'background-color': imagery.ground(base) } },
  imagery.layer(base === 'sat'),
  { id: 'base-fill', type: 'raster', source: 'waterfill', layout: { visibility: base === 'topo' ? 'none' : 'visible' }, paint: { 'raster-fade-duration': 0 } },
  { id: 'base-topo', type: 'raster', source: 'usgsTopo', layout: { visibility: base === 'topo' ? 'visible' : 'none' }, paint: { 'raster-fade-duration': 150 } },
  // Each layer starts as the background chosen shows it (applyBase), so
  // nothing of another background is drawn before the map has loaded (the
  // chart's grey land over the satellite, Stage 3, 20 Dec 2026).
  { id: 'deep4', type: 'fill', source: 'bay', 'source-layer': 'depth4', layout: { visibility: base === 'chart' ? 'visible' : 'none' }, paint: { 'fill-antialias': false, 'fill-color': ['step', ['to-number', ['get', 'DRVAL1'], 0], '#1f4a6e', 1.8, '#173a59', 5, '#0e2740'] } },
  { id: 'deep5', type: 'fill', source: 'bay', 'source-layer': 'depth5', layout: { visibility: base !== 'topo' ? 'visible' : 'none' }, paint: { 'fill-antialias': false, 'fill-color': ['step', ['to-number', ['get', 'DRVAL1'], 0], '#1f4a6e', 1.8, '#173a59', 5, '#0e2740'] } },
  { id: 'contour', type: 'line', source: 'bay', 'source-layer': 'contour', layout: { visibility: base !== 'topo' ? 'visible' : 'none' }, paint: { 'line-color': '#fff', 'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.05, 13, 0.18], 'line-width': 0.6 } },
  { id: 'land4', type: 'fill', source: 'bay', 'source-layer': 'land4', layout: { visibility: base === 'chart' ? 'visible' : 'none' }, paint: { 'fill-antialias': false, 'fill-color': '#2b2e31' } },
  { id: 'land5', type: 'fill', source: 'bay', 'source-layer': 'land5', layout: { visibility: base === 'chart' ? 'visible' : 'none' }, paint: { 'fill-antialias': false, 'fill-color': '#2b2e31' } },
  { id: 'shore4', type: 'line', source: 'bay', 'source-layer': 'coast4', maxzoom: 11, layout: { visibility: base !== 'topo' ? 'visible' : 'none' }, paint: { 'line-color': '#fff', 'line-opacity': base === 'sat' ? 0.35 : 0.6, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.35, 11, 0.9] } },
  { id: 'shore5', type: 'line', source: 'bay', 'source-layer': 'coast5', minzoom: 11, layout: { visibility: base !== 'topo' ? 'visible' : 'none' }, paint: { 'line-color': '#fff', 'line-opacity': base === 'sat' ? 0.35 : 0.6, 'line-width': 1 } },
  { id: 'piers', type: 'line', source: 'bay', 'source-layer': 'piers', minzoom: 12, paint: { 'line-color': '#fff', 'line-opacity': 0.4, 'line-width': 0.8 } },
  { id: 'restricted', type: 'line', source: 'bay', 'source-layer': 'restricted', layout: { visibility: 'none' }, paint: { 'line-color': '#ff6b5e', 'line-opacity': 0.7, 'line-width': 1, 'line-dasharray': [2, 2] } },
  { id: 'restricted-fill', type: 'fill', source: 'bay', 'source-layer': 'restricted', layout: { visibility: 'none' }, paint: { 'fill-color': '#ff6b5e', 'fill-opacity': 0.05 } },
  // Place names from USGS GNIS: cities far out, then rivers, towns and
  // waters, then islands and small places close in. White on a dark halo.
  ...NAME_TIERS.map(([tier, minzoom, size, font]) => ({ id: `names-${tier}`, type: 'symbol', source: 'names', minzoom, filter: ['==', ['get', 'kind'], tier],
    layout: { visibility: base !== 'topo' ? 'visible' : 'none', 'text-field': ['get', 'name'], 'text-font': [font], 'text-size': size, 'text-max-width': 8, 'text-padding': 4, 'symbol-sort-key': ['get', 'tier'] },
    paint: { 'text-color': tier === 'water' || tier === 'river' ? '#cfe3f5' : '#fff', 'text-halo-color': 'rgba(0,0,0,.85)', 'text-halo-width': 1.4, 'text-opacity': 0.92 } })),
];
const MAP_GROUPS = new Set();
const GROUP_SOURCES = ['bay', 'names', 'waterfill'];
const groupLayer = (d, g) => (GROUP_SOURCES.includes(d.source) ? [{ ...d, id: `${d.id}${SUF(g)}`, source: `${d.source}${SUF(g)}` }] : [d]);
function chartSourcesFor(g) {
  const out = [];
  if (g.files.tiles) out.push([`bay${SUF(g)}`, { type: 'vector', url: `pmtiles://${new URL(gfile('tiles', g), location.href).href}`, attribution: `Charts: NOAA ENC · Places: NOAA, ${g.id === 'md' ? 'Maryland DNR (MD iMAP)' : 'USGS GNIS'} · Not for navigation` }]);
  if (g.files.labels) out.push([`names${SUF(g)}`, { type: 'geojson', data: new URL(gfile('labels', g), location.href).href, attribution: 'Place names: USGS GNIS' }]);
  // Water outside the fine charts in one navy, and a land colour where the
  // satellite picture is black over land (tools/build-water-mask.mjs). Every
  // group shown keeps its own, so the satellite's gaps stay filled on both
  // sides of a group's edge (Corey, 17 Dec 2026: blank areas in Virginia).
  const fill = g.id === GROUP?.id ? GW.fill : GFILL.get(g.id);
  if (fill) out.push([`waterfill${SUF(g)}`, { type: 'image', url: new URL(fill.src, location.href).href, coordinates: fill.coordinates }]);
  return out;
}
const GFILL = new Map();
// Another group's water fill alone, without its charts or data, where the
// map shows water that no fill on the map covers: the map can be moved over
// every group's limits, and USGS has no satellite picture over open water
// from zoom 9 in, so without it that water shows the dark background in
// squares (Corey, 18 Dec 2026: off Cape May, with Virginia shown). A visitor
// who stays inside the fills already on the map loads nothing more.
// Which group's fill a bare point asks for: the group's own limits, and a
// degree to the south as the map's limits are (groupLimits) — not the half
// degree west and north, which is land the satellite covers (Shenandoah):
// a Maryland visitor on a wide screen would load Virginia's fill for nothing
// (review, 18 Dec 2026).
const fillLimits = g => g.map?.max_bounds && (g.id === 'md' ? g.map.max_bounds : [[g.map.max_bounds[0][0], g.map.max_bounds[0][1] - 1], g.map.max_bounds[1]]);
const FILL_LOADING = new Set();
const fillBox = f => { const c = f.coordinates; return [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))]; };
const inFill = (b, lon, lat) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
function fillGaps() {
  if (!map?.style?._loaded || allGroups().length < 2) return;
  const on = allGroups().filter(g => map.getSource(`waterfill${SUF(g)}`) && GFILL.get(g.id)).map(g => fillBox(GFILL.get(g.id)));
  const v = map.getBounds(), want = new Set();
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const lon = v.getWest() + ((v.getEast() - v.getWest()) * i) / 4, lat = v.getSouth() + ((v.getNorth() - v.getSouth()) * j) / 4;
    if (on.some(b => inFill(b, lon, lat))) continue;
    for (const g of allGroups()) { const l = fillLimits(g); if (l && !map.getSource(`waterfill${SUF(g)}`) && inFill([l[0][0], l[0][1], l[1][0], l[1][1]], lon, lat)) want.add(g); }
  }
  for (const g of want) {
    if (FILL_LOADING.has(g.id)) continue;
    FILL_LOADING.add(g.id);
    groupWater(g).then(w => {
      if (!map || map.getSource(`waterfill${SUF(g)}`)) return;
      GFILL.set(g.id, w.fill);
      map.addSource(`waterfill${SUF(g)}`, { type: 'image', url: new URL(w.fill.src, location.href).href, coordinates: w.fill.coordinates });
      // Just after the other groups' fills, under every chart layer.
      const order = map.getStyle().layers.map(l => l.id), d = CHART_LAYERS().find(x => x.source === 'waterfill');
      const same = order.filter(x => x === d.id || allGroups().some(y => x === `${d.id}${SUF(y)}`));
      const after = same.length ? Math.max(...same.map(x => order.indexOf(x))) : -1;
      map.addLayer({ ...d, id: `${d.id}${SUF(g)}`, source: `waterfill${SUF(g)}` }, after >= 0 ? order[after + 1] : undefined);
      applyBase(base);
    }).catch(() => {}).finally(() => FILL_LOADING.delete(g.id));
  }
}
// The first chart land layer of any group on the map: the forecast colour is
// drawn just under it, over all the water and under all the land.
const firstLand = () => map?.getStyle().layers.find(l => /^land4(-|$)/.test(l.id))?.id;
function forecastUnderLand() { const at = firstLand(); if (at && map.getLayer('fc-gl')) map.moveLayer('fc-gl', at); }
// Another group's chart and names, added to the map when that group is
// first shown. Its chart layers go in two runs: its water (depths and
// contours) just after the other groups' water, and its land and lines just
// after the other groups' land and lines. The map draws a mask for every
// tile each time the chart source changes from one layer to the next, so
// layers that took turns between two groups' charts made it redraw those
// masks about 400 times a frame and panning stuttered where both groups'
// charts show (Corey, 17 Dec 2026). The forecast colour (fc-gl) stays
// between all the water and all the land (forecastUnderLand), as it was
// with Maryland alone. Its fill and names each go just after the same layer
// of the groups already drawn. The background, layer and name settings
// chosen are then applied to it.
function addGroupMap(g) {
  if (!map || MAP_GROUPS.has(g.id)) return;
  const add = () => {
    if (MAP_GROUPS.has(g.id)) return;
    for (const [id, src] of chartSourcesFor(g)) if (!map.getSource(id)) map.addSource(id, src);
    MAP_GROUPS.add(g.id);
    const order = map.getStyle().layers.map(l => l.id);
    const chartIds = CHART_LAYERS().filter(d => d.source === 'bay').map(d => d.id);
    const waterIds = chartIds.slice(0, chartIds.indexOf('land4')), landIds = chartIds.slice(chartIds.indexOf('land4'));
    const ofGroups = id => order.filter(x => x === id || allGroups().some(y => x === `${id}${SUF(y)}`));
    for (const d of CHART_LAYERS()) {
      if (!GROUP_SOURCES.includes(d.source)) continue;
      const src = `${d.source}${SUF(g)}`; if (!map.getSource(src)) continue;
      const same = d.source === 'bay' ? (waterIds.includes(d.id) ? waterIds : landIds).flatMap(ofGroups) : ofGroups(d.id);
      const after = same.length ? Math.max(...same.map(x => order.indexOf(x))) : -1;
      const before = after >= 0 ? order[after + 1] : undefined;
      const id = `${d.id}${SUF(g)}`;
      if (map.getLayer(id)) continue; // its water fill, drawn before the group was shown (fillGaps)
      map.addLayer({ ...d, id, source: src }, before);
      order.splice(after >= 0 ? after + 1 : order.length, 0, id);
    }
    forecastUnderLand();
    applyBase(base);
    const r = LAYERS.find(l => l.id === 'restricted'); if (r) setLayer('restricted', r.on);
    declutter();
  };
  try { add(); } catch { map.once('load', add); }
}

const savedAt = () => (!LINK_SPOT && !LINK_FC && !LINK_REGION && Array.isArray(saved.center) && saved.center.length === 2 && saved.center.every(Number.isFinite) && Number.isFinite(saved.zoom) ? saved : null);
function initMap() {
  pmProtocol();
  // Back where the visitor left it, unless a shared spot link or a #region= link says otherwise.
  const at = savedAt();
  // The group shown's chart and names are its own sources (Maryland's are
  // "bay" and "names", as always), drawn with CHART_LAYERS. Another group's
  // are added only once it is shown (addGroupMap), so a visitor never loads a
  // group's tiles or labels they do not look at.
  MAP_GROUPS.clear(); MAP_GROUPS.add(GROUP.id);
  const sources = {
    ...Object.fromEntries(chartSourcesFor(GROUP)),
    // The background (owners, 14 Dec 2026): USGS The National Map, public
    // domain, no key. Satellite first, the USGS topo map as the second
    // choice, and our own chart if USGS does not answer.
    usgsImg: imagery.source(),
    usgsTopo: { type: 'raster', tileSize: 256, maxzoom: 16, tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}'], attribution: 'Map: USGS The National Map' },
  };
  const box = groupView(GROUP);
  map = new maplibregl.Map({
    container: 'map', attributionControl: false,
    ...(at ? { center: at.center, zoom: at.zoom } : { bounds: box, fitBoundsOptions: { padding: 10 } }),
    // Names fade in and out as they are placed, except for a visitor who asked
    // for reduced motion (300 ms is MapLibre's own).
    fadeDuration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300,
    maxBounds: MAX_BOUNDS(), minZoom: 6.5, maxZoom: 15.5, maxPitch: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    style: {
      version: 8,
      sources,
      glyphs: new URL('glyphs/', location.href).href + '{fontstack}/{range}.pbf',
      layers: CHART_LAYERS().flatMap(d => groupLayer(d, GROUP)).filter(l => !l.source || l.source in sources),
    },
  });
  intro.mapCreated(map);
  // Flat and north up only (owners, 19 Dec 2026): no two-finger twist, and no
  // Shift+arrow keys turning or tilting the map.
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, trackUserLocation: false }), 'bottom-right');
  // The Forecast button is in the top row, left of Layers (Corey, 19 Dec
  // 2026), in index.html: always in sight, out of the map's corners.
  // A part of the Bay chosen: framed before the first tiles are asked for,
  // so the whole group's view is not loaded first and then left (load times).
  if (region !== 'all' && !at) fitRegion(region, false);
  // If USGS does not answer, fall back to our own chart for this visit and say so.
  let imgOk = false, imgErr = 0;
  const USGS = [...IMG_SOURCES, 'usgsTopo'];
  map.on('sourcedata', e => { if (USGS.includes(e.sourceId) && e.tile) imgOk = true; });
  earlyPicture();
  map.on('error', e => {
    if (!USGS.includes(e.sourceId) || imgOk || baseFailed) return;
    if (++imgErr >= 4) { baseFailed = true; applyBase('chart'); const n = $('#base-note'); if (n) { n.hidden = false; n.textContent = 'The USGS background is not answering, so the plain dark background is shown.'; } }
  });
  map.on('load', () => {
    applyBase(base);
    // Measure this phone once the map is first still, then the sharp picture (high tier).
    QUALITY.start(map); imagery.start(); depthShade.start(); shore.start(); seafloor.start();
    map.addSource('zones', { type: 'geojson', data: zonesGeo() });
    const sg = spotsGeo();
    map.addSource('spots', { type: 'geojson', data: sg });
    hot.setPoints(sg.features.filter(f => f.properties.rated).map(f => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], g: f.properties.g, big: f.properties.big, pa: f.properties.pa }))); seafloor.forecast();
    map.addSource('stations', { type: 'geojson', data: stationsGeo() });
    map.addSource('tidest', { type: 'geojson', data: predGeo('tide') });
    map.addSource('curst', { type: 'geojson', data: predGeo('current') });
    map.addSource('landmarks', { type: 'geojson', data: landmarksGeo() });
    const zoneOpacity = (hi, lo) => ['interpolate', ['linear'], ['zoom'], 7, hi, 11, lo];
    // Zones glow from far out; the glow fades as the named places appear.
    const zoneStrength = ['interpolate', ['linear'], ['get', 'g'], 2, 0, 3, 0.25, 5, 1];
    map.addLayer({ id: 'zone-glow', type: 'line', source: 'zones', filter: ['==', ['get', 'rated'], 1], paint: { 'line-color': COLORS, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 12], 'line-blur': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 10], 'line-opacity': ['*', zoneStrength, 0.8] } });
    map.addLayer({ id: 'zone-fill', type: 'fill', source: 'zones', filter: ['==', ['get', 'rated'], 1], paint: { 'fill-color': COLORS, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 7, ['*', zoneStrength, 0.45], 12, ['*', zoneStrength, 0.1]] } });
    map.addLayer({ id: 'zone-line', type: 'line', source: 'zones', paint: { 'line-color': ['case', ['==', ['get', 'rated'], 1], COLORS, '#3a3a3a'], 'line-width': 1, 'line-opacity': zoneOpacity(0.9, 0.5) } });
    // The gold heat and the glow round the best spots, clipped to the water
    // (red team P25): drawn by hotgl.js, which keeps the heatmap's look.
    map.addLayer(hot.layer);
    const minZ = ['case', ['==', ['get', 'big'], 1], 8.5, 10.5];
    const visible = ['>=', ['zoom'], 0];
    map.addLayer({ id: 'spot', type: 'circle', source: 'spots', minzoom: 8.5, filter: visible, paint: {
      'circle-color': ['case', ['==', ['get', 'rated'], 1], COLORS, '#000'],
      // A partial rating keeps its word's colour, a little fainter, with a grey ring (and says so in its card).
      'circle-stroke-color': ['case', ['==', ['get', 'mine'], 1], '#fff', ['==', ['get', 'pa'], 1], '#9a9a9a', ['==', ['get', 'rated'], 1], '#000', '#6a6a6a'],
      'circle-stroke-width': ['case', ['==', ['get', 'mine'], 1], 2.5, 1],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8.5, ['case', ['==', ['get', 'big'], 1], 4, 2.5], 14, ['case', ['==', ['get', 'big'], 1], 9, 7]],
      'circle-opacity': ['step', ['zoom'], ['case', ['==', ['get', 'big'], 1], ['case', ['==', ['get', 'pa'], 1], 0.75, 1], 0], 10.5, ['case', ['==', ['get', 'pa'], 1], 0.75, 1]],
      'circle-stroke-opacity': ['step', ['zoom'], ['case', ['==', ['get', 'big'], 1], 1, 0], 10.5, 1] } });
    void minZ;
    // The day's top spots for the hour shown (and the visitor's saved ones) as
    // gold dots from far out, where the named places are not drawn yet. Part
    // of the Hot Map, on with the heat, over any forecast layer.
    map.addLayer({ id: 'spot-fc', type: 'circle', source: 'spots', maxzoom: 10.5, layout: { visibility: 'none' }, filter: ['all', ['==', ['get', 'rated'], 1], ['any', ['==', ['get', 'top'], 1], ['==', ['get', 'mine'], 1]]], paint: {
      'circle-color': COLORS, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 4, 10, 5.5, 14, 8], 'circle-stroke-color': ['case', ['==', ['get', 'pa'], 1], '#9a9a9a', '#000'], 'circle-stroke-width': 1, 'circle-opacity': ['case', ['==', ['get', 'pa'], 1], 0.75, 1] } });
    map.addLayer({ id: 'spot-sel', type: 'circle', source: 'spots', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    // On High the dots fade across their zooms (Stage 4, spotPaint).
    spotPaint();
    // The landmark names, beside their place so they do not cover its dot.
    map.addLayer({ id: 'names-landmark', type: 'symbol', source: 'landmarks', minzoom: 8,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Open Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 12, 13], 'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 0.7, 'text-padding': 2 },
      paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.9)', 'text-halo-width': 1.6 } });
    // Condition layers: each station at its true position. Grey when not reporting.
    for (const k of ['water_temperature', 'salinity', 'wind', 'waves']) map.addLayer({ id: `st-${k}`, type: 'circle', source: 'stations', layout: { visibility: 'none' }, filter: ['>=', ['get', k], 0], paint: {
      'circle-radius': 8, 'circle-color': ['case', ['==', ['get', k], 1], '#fff', '#555'], 'circle-stroke-color': '#000', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'st-tide', type: 'circle', source: 'tidest', layout: { visibility: 'none' }, paint: { 'circle-radius': 5, 'circle-color': '#000', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
    map.addLayer({ id: 'st-current', type: 'circle', source: 'curst', layout: { visibility: 'none' }, paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } });
    // The buoys, always on: a ring with a dot, white when reporting and grey
    // when not (several are pulled for winter). A tap opens the buoy's table.
    const buoyCol = ['case', ['==', ['get', 'ok'], 1], '#fff', '#8a8a8a'];
    map.addLayer({ id: 'buoy', type: 'circle', source: 'stations', filter: ['==', ['get', 'buoy'], 1], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 5.5, 12, 8], 'circle-color': '#000', 'circle-stroke-color': buoyCol, 'circle-stroke-width': 2.5 } });
    map.addLayer({ id: 'buoy-dot', type: 'circle', source: 'stations', filter: ['==', ['get', 'buoy'], 1], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 1.6, 12, 2.6], 'circle-color': buoyCol } });
    const showLayers = () => {
      for (const l of LAYERS) {
        const done = setLayer(l.id, l.on);
        // No wave forecast this run: open on the Hot Map rather than an empty layer.
        if (l.fc && l.on) Promise.resolve(done).then(ok => { if (ok === false && l.on) { const b = document.querySelector(`#layer-list [data-layer="${l.id}"]`); setLayer(l.id, false); syncTicks(); } });
      }
      applyHeat();
      renderMarkers();
    };
    if (intro.layersWait()) {
      // First load on High (intro.js): the heat, spots, zones and layers wait
      // under the outline until the picture is in, then fade in together; if
      // the picture came in before the map had loaded (earlyPicture), now.
      // The buoys too, always on and added just above: with the picture
      // already in, they would pop in on their own (review, 20 Dec 2026).
      const BUOYS = ['buoy', 'buoy-dot'];
      for (const id of [...HEAT_LAYERS, ...BUOYS]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
      hot.setVisible(false); seafloor.forecast();
      const fcOn = LAYERS.find(l => l.fc && l.on), pre = fcOn ? Promise.race([fc.preload(fcOn.id).catch(() => {}), new Promise(r => setTimeout(r, XFADE.hold))]) : null;
      const show = () => { for (const id of BUOYS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); showLayers(); };
      intro.reveal(tilesLoaded(map), () => Promise.resolve(pre).then(() => xf.crossfade(marksIn(show), { kind: 'layer', ms: XFADE.off })));
    } else showLayers();
    // A dot is small for a finger: anything within 12 px counts, the nearest wins.
    const dotAt = pt => {
      const r = 12, layers = ['spot', 'spot-fc'].filter(id => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
      if (!layers.length) return null;
      const near = d => { const q = map.project(d.geometry.coordinates); return (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2; };
      return map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers })
        .filter(x => x.layer.id === 'spot-fc' || map.getZoom() >= 10.5 || x.properties.big)
        .sort((a, b) => near(a) - near(b))[0] || null;
    };
    // A buoy: anything within 22 px counts (a 44 px target), the nearest wins.
    const buoyAt = pt => {
      if (!map.getLayer('buoy')) return null;
      const r = 22, near = d => { const q = map.project(d.geometry.coordinates); return (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2; };
      return map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ['buoy'] }).filter(f => near(f) <= r * r).sort((a, b) => near(a) - near(b))[0] || null;
    };
    const tap = e => {
      // A buoy and a spot dot side by side (Gooses Reef): the nearer wins.
      const f = dotAt(e.point), b = buoyAt(e.point);
      const d2 = x => { const q = map.project(x.geometry.coordinates); return (q.x - e.point.x) ** 2 + (q.y - e.point.y) ** 2; };
      if (f && !(b && d2(b) < d2(f))) { select(f.properties.id, { fly: false }); return setSheet('half'); }
      if (b && openFc({ kind: 'buoy', id: b.properties.id })) return;
      if (f) { select(f.properties.id, { fly: false }); return setSheet('half'); }
      const st = map.queryRenderedFeatures(e.point, { layers: LAYERS.filter(l => l.on && l.id !== 'restricted').map(l => `st-${l.id}`).filter(id => map.getLayer(id)) })[0];
      if (st) { openCtx({ kind: 'station', id: st.properties.id ?? null, key: st.properties.key ?? null }); return setSheet('half'); }
      const z = map.queryRenderedFeatures(e.point, { layers: ['zone-fill', 'zone-line'] })[0];
      if (z) { select(z.properties.id, { fly: false }); return setSheet('half'); }
      const r = map.queryRenderedFeatures(e.point, { layers: ALLG(['restricted-fill']).filter(id => map.getLayer(id)) })[0];
      if (r) return new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(e.lngLat).setDOMContent(h('div', h('strong', r.properties.OBJNAM || 'Restricted area'), h('p.sub', 'A restricted, security or military area on NOAA\'s chart. The map rates nothing inside it. Check the chart and the Coast Guard before you go near it.'))).addTo(map);
      // Anywhere else: the forecast for that point and hour.
      // On a phone the card floats across the map, with a gold ring at the
      // point; a popup does not fit beside the point on a narrow screen.
      if (innerWidth < 600) return showTapCard(e.lngLat);
      tapPop?.remove();
      const pop = tapPop = new maplibregl.Popup({ maxWidth: '300px', className: 'fc-popup' }).setLngLat(e.lngLat).setDOMContent(h('p.sub', 'Loading the forecast…')).addTo(map);
      fc.tapCard(e.lngLat, barAt(), ti === 0).then(node => pop.setDOMContent(node));
    };
    // For the tests: what a tap at a page point would open first, the same
    // order as tap() (a spot dot, a buoy, a station, a zone, a restricted area),
    // or null for open map (the forecast card).
    window.nvrTapTarget = (x, y) => {
      const r = map.getContainer().getBoundingClientRect(), pt = new maplibregl.Point(x - r.x, y - r.y);
      if (dotAt(pt)) return 'spot';
      if (buoyAt(pt)) return 'buoy';
      const q = ids => map.queryRenderedFeatures(pt, { layers: ids.filter(id => map.getLayer(id)) }).length > 0;
      if (q(LAYERS.filter(l => l.on && l.id !== 'restricted').map(l => `st-${l.id}`))) return 'station';
      if (q(['zone-fill', 'zone-line'])) return 'zone';
      if (q(ALLG(['restricted-fill']))) return 'restricted';
      return null;
    };
    // A double tap zooms on every view (red team P41): a single tap waits
    // until a second one is ruled out, and a double tap never opens anything.
    let tapWait = null, tapFirst = null;
    map.on('click', e => {
      if (Date.now() - layersClosedAt < 700) return;
      if (tapWait && Math.hypot(e.point.x - tapFirst.x, e.point.y - tapFirst.y) < 40) { clearTimeout(tapWait); tapWait = null; return; }
      clearTimeout(tapWait); tapFirst = e.point;
      tapWait = setTimeout(() => { tapWait = null; tap(e); }, 320);
    });
    // On a touch screen the second tap of a double tap may not reach 'click'
    // (the map takes it for its zoom), so a second touch, or the zoom
    // starting, also cancels the waiting tap.
    const cancelTap = () => { clearTimeout(tapWait); tapWait = null; };
    map.on('dblclick', cancelTap); map.on('zoomstart', cancelTap);
    map.getCanvasContainer().addEventListener('touchstart', e => { if (tapWait && e.touches.length >= 1) cancelTap(); }, { passive: true });
    for (const id of ['spot', 'zone-fill', 'buoy']) { map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; }); map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; }); }
    syncPointMark();
    // A forecast table link: the map moves to its buoy or point.
    if (LINK_FC) { const p = LINK_FC.kind === 'point' ? LINK_FC : posOfId(LINK_FC.id); if (p) map.jumpTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 9.5) }); }
    document.body.dataset.mapReady = '1';
    // Not after a forecast link's jump: the map shows its buoy or point, as
    // the link says (a Virginia buoy's link carries its part of the Bay).
    if (region !== 'all' && !at && !LINK_FC) fitRegion(region, false);
    // From here on, where the visitor moves the map is kept for next time.
    map.once('idle', () => { map.on('moveend', () => { const c = map.getCenter(); saveView({ center: [+c.lng.toFixed(5), +c.lat.toFixed(5)], zoom: +map.getZoom().toFixed(2) }); }); });
  });
  // After a move: the lists follow the map, the other group's water fill is
  // fetched if it comes into view, and the warnings bar names the warning for
  // the water now in view. map.resize() also ends in 'moveend', with the
  // centre and zoom unchanged, and the sheet, panel and time bar resize the
  // map as they move, so this ran several times per sheet move. A moveend that leaves the camera where it was now runs it
  // once, 150 ms after the last one; a real move runs it at once, as before
  // (Stage 3, 20 Dec 2026).
  let endKey = '', endT = null;
  const camAt = () => { const c = map.getCenter(); return `${c.lng},${c.lat},${map.getZoom()}`; };
  const ended = () => { clearTimeout(endT); endKey = camAt(); onMove(); fillGaps(); renderWarnBar(); };
  map.on('moveend', () => { if (camAt() !== endKey) ended(); else { clearTimeout(endT); endT = setTimeout(ended, 150); } });
  map.once('load', fillGaps);
  map.once('load', () => renderWarnBar());
  map.on('moveend', () => fc.moved());
  map.on('resize', () => fc.moved());
  map.on('zoomend', zoomClass);
  map.on('moveend', () => requestAnimationFrame(declutter));
  // A drag pan does not always end in 'moveend' (with inertia cut short the
  // map can come to rest without one), which left labels under controls or
  // off screen after about one pan in twenty. So the labels are also sorted
  // out once the map has been still for a moment, and when it goes idle.
  let settleT = null;
  map.on('move', () => { clearTimeout(settleT); settleT = setTimeout(() => requestAnimationFrame(declutter), 160); });
  // On idle only after a change: the map moved, or tiles, data or the style
  // changed since the last time. A forecast layer that animates sends the map
  // idle after about every second frame with nothing changed (about 30 times
  // a second on a phone), and sorting the labels each time kept a still map
  // busy (Stage 3, 20 Dec 2026). The first idle after a move still runs, once
  // the names have faded in where they settle.
  let idleDirty = true, idleKey = '';
  const camKey = () => { const c = map.getCenter(), cv = map.getCanvas(); return `${c.lng},${c.lat},${map.getZoom()},${cv.width}x${cv.height}`; };
  for (const ev of ['data', 'sourcedata', 'styledata']) map.on(ev, () => { idleDirty = true; });
  map.on('idle', () => {
    const k = camKey(); if (!idleDirty && k === idleKey) return;
    idleDirty = false; idleKey = k; requestAnimationFrame(declutter);
  });
  map.on('moveend', () => placeTapCard());
}
function refreshMap() {
  if (!map?.getSource('spots')) return;
  const sg = spotsGeo();
  map.getSource('spots').setData(sg);
  hot.setPoints(sg.features.filter(f => f.properties.rated).map(f => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], g: f.properties.g, big: f.properties.big, pa: f.properties.pa }))); seafloor.forecast();
  map.getSource('zones').setData(zonesGeo());
  map.getSource('tidest')?.setData(predGeo('tide'));
  map.getSource('curst')?.setData(predGeo('current'));
  map.setFilter('spot-sel', ['==', ['get', 'id'], selected || '']);
}
let tapMark = null, tapAt = null, tapPop = null;
// On a short map (a short phone with the sheet raised) there is no room for
// the card and the ring between the top controls and the time bar: the sheet
// drops to its one line while the card is open, as it does for Layers, and
// comes back when the card is closed.
let sheetBeforeTap = null;
function closeTapCard() {
  $('#fc-tap').hidden = true; tapMark?.remove(); tapMark = null; tapAt = null; fc.moved();
  if (sheetBeforeTap) { if (sheet === 'closed') setSheet(sheetBeforeTap); sheetBeforeTap = null; }
}
// The card follows the time bar while it is open.
async function showTapCard(lngLat) {
  const box = $('#fc-tap'), body = $('#fc-tap-body');
  tapMark?.remove(); tapAt = lngLat; tapPanned = false;
  tapMark = new maplibregl.Marker({ element: h('div.tapring', { 'aria-hidden': 'true' }) }).setLngLat(lngLat).addTo(map);
  if (!wide() && sheet !== 'closed') {
    if ($('#timebar').getBoundingClientRect().top - controlsBottom() < 200) { sheetBeforeTap = sheet; setSheet('closed'); }
  }
  body.replaceChildren(h('p.sub', 'Loading the forecast…')); box.hidden = false;
  placeTapCard(); fc.moved();
  const t = barAt(), node = await fc.tapCard(lngLat, t, ti === 0);
  if (tapAt === lngLat && barAt() === t) body.replaceChildren(node);
  placeTapCard();
}
// The phone's tap card sits in the free map between the top controls (the
// warnings, the Hot Map switch and Layers, and the keys row under them with
// "Not for navigation") and the sign-up bar, or the time
// bar when the sign-up bar is not shown, so it covers none of them. It goes
// above or below the tapped ring, on the side with more room, so the ring
// stays in sight; a longer card scrolls inside itself with "More" at its
// bottom edge. When neither side has room for the card, the map moves the
// ring once towards the edge of the free area.
let tapPanned = false;
// The foot of the top controls: the Hot Map switch and Layers, and the keys
// row under them (the wave key and "Not for navigation", which must stay in
// sight at all times, so the card never goes over it).
function controlsBottom() {
  let b = $('.top-dock .tools').getBoundingClientRect().bottom;
  for (const k of document.querySelectorAll('.keys > *')) if (!k.hidden && k.offsetParent) b = Math.max(b, k.getBoundingClientRect().bottom);
  return b;
}
function placeTapCard() {
  const el = $('#fc-tap'); if (el.hidden) return;
  const wrap = $('#mapwrap').getBoundingClientRect();
  const jb = $('#joinbar'), jbOn = jb.offsetParent !== null && !jb.hidden;
  const T = controlsBottom() + 6, F = Math.min(jbOn ? jb.getBoundingClientRect().top : Infinity, $('#timebar').getBoundingClientRect().top) - 6;
  const y = tapAt && map ? $('#map').getBoundingClientRect().top + map.project(tapAt).y : null;
  const above = y == null ? F - T : Math.min(y - 18, F) - T, below = y == null ? -1 : F - Math.max(y + 18, T);
  const under = below > above, room = Math.max(above, below);
  el.style.maxHeight = `${Math.max(72, Math.floor(room))}px`;
  el.style.right = '';
  if (under) { el.style.top = 'auto'; el.style.bottom = `${Math.round(wrap.bottom - F)}px`; }
  else { el.style.bottom = 'auto'; el.style.top = `${Math.round(T - wrap.top)}px`; }
  // The locate and zoom buttons stay uncovered: a card that would reach
  // them stops short of them, narrower, beside them.
  const zb = [...document.querySelectorAll('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group')].filter(x => x.offsetParent);
  const z = zb.length ? zb.map(x => x.getBoundingClientRect()).reduce((a, b) => ({ top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom), left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), width: 1 })) : null;
  if (z?.width) {
    const c = el.getBoundingClientRect();
    if (c.top < z.bottom && c.bottom > z.top && c.right > z.left) {
      el.style.right = `${Math.round(wrap.right - z.left + 6)}px`;
    }
  }
  tapCue();
  if (y == null || tapPanned || map.isMoving() || room >= Math.min(el.scrollHeight, 220)) return;
  tapPanned = true;
  const dy = y - (under ? T + 24 : F - 24);
  if (QUALITY.on('camera')) camNudge(map, 0, dy); else map.panBy([0, dy], { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250 });
  map.once('moveend', () => requestAnimationFrame(placeTapCard));
}
const tapCue = () => { const el = $('#fc-tap'); el.classList.toggle('more', !el.hidden && el.scrollHeight - el.scrollTop - el.clientHeight > 6); };
$('#fc-tap').addEventListener('scroll', tapCue, { passive: true });
$('#fc-tap-x').addEventListener('click', closeTapCard);
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#fc-tap').hidden) closeTapCard(); });
function setLayer(id, on) {
  const l = LAYERS.find(x => x.id === id); l.on = on;
  // The moving forecast layers: one at a time.
  if (l.fc) { if (on) for (const x of LAYERS) if (x.fc && x !== l) x.on = false; return fc.setLayer(id, on); }
  if (!map?.getLayer) return;
  const ids = id === 'restricted' ? ALLG(['restricted', 'restricted-fill']) : [`st-${id}`];
  for (const x of ids) if (map.getLayer(x)) map.setLayoutProperty(x, 'visibility', on ? 'visible' : 'none');
  renderMarkers();
}
// Each switched-on layer labels its stations with the reading itself, the
// station's own number (or "not reporting" in grey), above its true position.
// Tide and current predictions show their next high, low or slack, and only
// once zoomed in, as there are many of them.
let markers = [];
// The forecast grid's value for a station's layer, for an hour ahead.
const FCV = {
  water_temperature: v => (v.water.water != null ? `${v.water.water.toFixed(1)}°F` : null),
  salinity: v => (v.water.salt != null ? `${v.water.salt.toFixed(1)} PSU` : null),
  wind: v => (v.wind.wspd != null ? `${compass(v.wind.wdir)} ${v.wind.wspd.toFixed(0)} kn` : null),
  waves: v => (v.waves.wave != null ? `${v.waves.wave.toFixed(1)} ft` : null),
};
const SHORTV = { water_temperature: r => `${r.value.toFixed(1)}°F`, salinity: r => `${r.value} PSU`, wind: r => `${r.dir ? r.dir + ' ' : ''}${r.speed.toFixed(1)} kn`, waves: r => `${r.value.toFixed(1)} ft` };
// On High (Stage 4, flag marks) a label drawn again (each hour) keeps
// whether it was shown or hidden, so the labels already there do not blink;
// a label new to the map waits hidden until declutter shows it, and fades in.
const mkKey = el => (el.dataset.station ? `s${el.dataset.station}` : `p${el.dataset.pred}`);
function renderMarkers() {
  const was = marksFx() ? new Map(markers.map(m => [mkKey(m.getElement()), m.getElement().classList.contains('hid')])) : null;
  for (const m of markers) m.remove(); markers = [];
  if (!map || !report) return;
  const on = LAYERS.filter(l => l.on && l.id !== 'restricted');
  const add = (lon, lat, el, k) => { if (was && was.get(mkKey(el)) !== false) el.classList.add('hid'); el.dataset.oy = String(-8 - 22 * k); markers.push(new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -8 - 22 * k] }).setLngLat([lon, lat]).addTo(map)); };
  // One label per station, with every switched-on reading it has. On the
  // current hour: the station's latest measurement, with its time and age.
  // On an hour ahead: the forecast grid's value at the station for that
  // hour, labelled Forecast; never the earlier measurement (red team P13).
  const vals = on.filter(l => SHORTV[l.id]);
  const t = barAt(), now = ti === 0;
  for (const s of allStations()) {
    const rs = vals.map(l => s.readings[l.id]).filter(Boolean);
    if (!rs.length) continue;
    const { lat, lon } = posOf(s), ok = vals.filter(l => s.readings[l.id]?.ok);
    if (now) {
      const ats = [...new Set(ok.map(l => s.readings[l.id].at))];
      const parts = ok.map(l => `${SHORTV[l.id](s.readings[l.id])}${ats.length > 1 ? ` (${measuredText(s.readings[l.id].at)})` : ''}`);
      const txt = parts.join(' · ') + (ats.length === 1 ? ` · ${measuredText(ats[0])}` : '');
      add(lon, lat, h(`button.mk${ok.length ? '' : '.off'}`, { type: 'button', 'data-station': s.id, 'data-measured-mk': ats.length === 1 ? ats[0] : '', title: `${s.name}: ${ok.length ? `measured ${txt}` : 'not reporting'}` }, ok.length ? txt : '—'), 0);
    } else {
      const el = h('button.mk.fcst', { type: 'button', 'data-station': s.id, title: `${s.name}: forecast for ${fmtDay(t)} ${fmtTime(t)}` }, 'Forecast …');
      add(lon, lat, el, 0);
      fc.valuesAt(lon, lat, t).then(v => {
        const txt = vals.map(l => FCV[l.id]?.(v)).filter(Boolean);
        el.textContent = txt.length ? `Forecast ${txt.join(' · ')}` : 'No forecast for this hour';
        el.classList.toggle('off', !txt.length);
        el.title = `${s.name}: ${txt.length ? `forecast for ${fmtDay(t)} ${fmtTime(t)}: ${txt.join(', ')}. ${[v.wind, v.waves, v.water].map(x => x.src).filter(Boolean)[0] || ''}` : `no forecast for ${fmtDay(t)} ${fmtTime(t)} here`}`;
        requestAnimationFrame(declutter);
      }).catch(() => { el.textContent = 'Forecast not loaded'; el.classList.add('off'); });
    }
  }
  for (const kind of ['tide', 'current']) {
    if (!on.some(l => l.id === kind)) continue;
    for (const f of predGeo(kind).features) {
      const key = f.properties.key, src = kind === 'tide' ? R.tide[key] : R.cur[key];
      const next = src?.events.find(e => Date.parse(e.at) > (ti === 0 ? Date.now() : barAt()));
      if (!next) continue;
      const txt = kind === 'tide' ? `${next.type === 'high' ? 'H' : 'L'} ${fmtTime(next.at)}` : `${next.type === 'slack' ? 'Slack' : next.type === 'flood' ? 'Max flood' : 'Max ebb'} ${fmtTime(next.at)}`;
      add(f.geometry.coordinates[0], f.geometry.coordinates[1], h('button.mk.pred', { type: 'button', 'data-pred': key, title: `${src.name}: next ${txt} (NOAA prediction)` }, txt), kind === 'current' && on.some(l => l.id === 'tide') ? 1 : 0);
    }
  }
  zoomClass();
}
// Labels never sit on top of each other: in order (readings that are in,
// then not reporting, then tide, then current), a label that would overlap
// one already shown waits until you zoom in.
//
// Nor do they sit under the controls drawn over the map (the warnings, the
// Hot Map switch and Layers, the keys, the sign-up bar, the locate and zoom
// buttons, the time bar, the forecast card, the sheet), which covered their
// time and age on phones: a label slides sideways clear of them, as long as
// it still stands over its station; if it cannot, it is not shown.
const NO_GO = ['#banners', '#note', '.top-dock .tools > *', '.keys > *', '#fc-still', '#layers', '#zoomhint', '#fc-tap', '#joinbar', '#timebar', '.maplibregl-ctrl-group', '#panel'];
function noGoRects() {
  const out = [];
  for (const el of document.querySelectorAll(NO_GO.join(','))) {
    if (el.hidden || !el.offsetParent || getComputedStyle(el).visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width && r.height) out.push(r);
  }
  return out;
}
const hits = (a, b, pad = 2) => a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
// How many times the labels have been sorted (for the tests).
let declutters = 0;
function declutter() {
  declutters++;
  const rank = m => { const el = m.getElement(); return el.classList.contains('pred') ? (el.dataset.pred.includes(':') ? 3 : 2) : el.classList.contains('off') ? 1 : 0; };
  const kept = [], box = map?.getContainer().getBoundingClientRect();
  const nogo = box ? noGoRects() : [];
  // The part of the map on screen.
  const top = box ? Math.max(box.top, 0) : 0, bottom = box ? Math.min(box.bottom, innerHeight) : 0;
  // The page is written, then read once for every label, then written again
  // (Stage 3, 20 Dec 2026): each label was shown, read and moved in turn, a
  // fresh layout per label. Only a label that slides is read again.
  const all = [...markers].sort((a, b) => rank(a) - rank(b)), hide = [];
  // On High a label keeps its class while the page is read (visibility
  // leaves its box as it is), so only a label that comes or goes fades.
  const fade = marksFx();
  for (const m of all) { if (!fade) m.getElement().classList.remove('hid'); if (m.getOffset().x) m.setOffset([0, Number(m.getElement().dataset.oy || 0)]); }
  const first = all.map(m => { const el = m.getElement(); return el.offsetParent ? el.getBoundingClientRect() : null; });
  all.forEach((m, i) => {
    const el = m.getElement();
    if (!first[i]) return;
    // A label near the edge of the map slides sideways to stay whole on
    // screen (its time was cut off at 360 px); one whose station is off the
    // map is not shown.
    const oy = Number(el.dataset.oy || 0);
    let r = first[i];
    if (box) {
      const x = box.left + map.project(m.getLngLat()).x;
      if (x < box.left || x > box.right || r.top < top + 2 || r.bottom > bottom - 2) { hide.push(el); return; }
      const L = box.left + 4, Rt = box.right - 4;
      const fits = (l, rr) => l >= L && rr <= Rt && x >= l + 6 && x <= rr - 6;
      const at = dx => ({ left: r.left + dx, right: r.right + dx, top: r.top, bottom: r.bottom });
      let dx = r.left < L ? L - r.left : r.right > Rt ? Rt - r.right : 0;
      // Clear of the controls: the smallest slide that leaves the label
      // whole, on screen, over its station and under no control.
      if (nogo.some(n => hits(at(dx), n, 0))) {
        const tries = [];
        for (const n of nogo) {
          if (n.top >= r.bottom || n.bottom <= r.top) continue;
          tries.push(n.left - 4 - r.right, n.right + 4 - r.left);
        }
        const ok = tries.filter(d => { const q = at(d); return fits(q.left, q.right) && !nogo.some(n => hits(q, n, 0)); }).sort((a, b) => Math.abs(a) - Math.abs(b));
        if (!ok.length) { hide.push(el); return; }
        dx = ok[0];
      }
      if (dx) { m.setOffset([Math.round(dx), oy]); r = el.getBoundingClientRect(); }
    }
    if (kept.some(k => hits(r, k))) hide.push(el);
    else kept.push(r);
  });
  if (fade) { const hs = new Set(hide); for (const m of all) m.getElement().classList.toggle('hid', hs.has(m.getElement())); }
  else for (const el of hide) el.classList.add('hid');
  // The forecast's numbers keep off the labels now shown.
  fc.placeNumbers();
}
// The station labels shown, in the map's own coordinates (for the forecast's numbers).
function markBoxes() {
  if (!map) return [];
  const m = map.getContainer().getBoundingClientRect();
  return markers.map(x => x.getElement()).filter(el => el.offsetParent && !el.classList.contains('hid') && getComputedStyle(el).display !== 'none').map(el => {
    const r = el.getBoundingClientRect();
    return { x0: r.left - m.left - 2, x1: r.right - m.left + 2, y0: r.top - m.top - 2, y1: r.bottom - m.top + 2 };
  });
}
// Controls that grow, shrink, open or close move what labels must avoid.
// And once the sheet or a control has finished sliding. On High (Stage 4,
// flag marks) each label's and number's own fade ends here too, twice for
// a label that goes, which sorted every label again once per fade: a
// finished fade moves nothing the labels must avoid, so it is let pass. On
// Standard labels and numbers never fade, and every end counts as before.
const ownFade = e => document.body.classList.contains('fx-marks') && (e.propertyName === 'opacity' || e.propertyName === 'visibility') && !!e.target.closest?.('.mk, .fcb');
for (const s of ['#mapwrap', '#panel', '#timebar', '.top-dock']) $(s).addEventListener('transitionend', e => { if (!ownFade(e)) requestAnimationFrame(declutter); });
if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => requestAnimationFrame(declutter)); for (const s of ['#timebar', '#joinbar', '.top-dock', '#panel', '#fc-tap']) ro.observe($(s)); }
function zoomClass() {
  if (!map) return;
  const low = map.getZoom() < 9.5;
  map.getContainer().classList.toggle('z-low', low);
  $('#zoomhint').hidden = !(low && LAYERS.some(l => (l.id === 'tide' || l.id === 'current') && l.on));
  requestAnimationFrame(declutter);
}
// A station or prediction point tapped on the map, shown in the panel.
function stationView(id, key) {
  const box = [];
  if (key && R.tide[key]) {
    const t = R.tide[key];
    box.push(h('h3', t.name), h('p.sub', 'NOAA tide predictions'), h('ul', ...t.events.filter(e => Date.parse(e.at) >= Date.now() - 3 * 3600000).slice(0, 6).map(e => h('li', `${e.type === 'high' ? 'High' : 'Low'} ${fmtDay(e.at)} ${fmtTime(e.at)}, ${e.ft.toFixed(1)} ft`))), h('p', link(`https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=${key}`, 'NOAA station page')));
  } else if (key && R.cur[key]) {
    const c = R.cur[key];
    box.push(h('h3', c.name), h('p.sub', 'NOAA current predictions'), h('ul', ...c.events.filter(e => Date.parse(e.at) >= Date.now() - 3 * 3600000).slice(0, 6).map(e => h('li', ...withTerms(h, `${e.type === 'slack' ? 'Slack' : `Max ${e.type}`} ${fmtDay(e.at)} ${fmtTime(e.at)}${e.type === 'slack' ? '' : `, ${e.kn.toFixed(1)} kn`}`)))), h('p', link(`https://tidesandcurrents.noaa.gov/noaacurrents/predictions?id=${key.split(':')[0]}`, 'NOAA station page')));
  } else {
    let s = null; for (const g of report.regions) for (const x of g.stations) if (x.id === id) s = x;
    if (!s) return [h('p.sub', 'This station is not in today\'s report.')];
    box.push(h('h3', s.name), h('p.sub', s.source === 'coops' ? 'NOAA tide station' : 'NOAA buoy'), ...Object.keys(s.readings).filter(k => RKIND[k]).map(k => stationLine(s, k)), h('p', link(s.link, s.source === 'coops' ? 'NOAA station page' : 'NOAA buoy page')));
  }
  return box;
}
// One reading at one station: the station's own number and time, or when it
// last reported. Never a value from anywhere else.
const RKIND = { water_temperature: ['Water', r => `${r.value.toFixed(1)}°F`], salinity: ['Salinity', r => `${r.value} PSU`], wind: ['Wind', r => `${r.dir ? r.dir + ' ' : ''}${r.speed.toFixed(1)} kn${r.gust != null ? `, gusts ${r.gust.toFixed(1)}` : ''}`], waves: ['Waves', r => `${r.value.toFixed(1)} ft`], air_pressure: ['Pressure', r => `${r.value.toFixed(1)} mb`], water_level: ['Water level', r => `${r.value.toFixed(2)} ft above MLLW`], oxygen: ['Dissolved oxygen', r => `${r.value.toFixed(1)} mg/L`], turbidity: ['Turbidity', r => `${r.value} FTU`] };
function stationLine(s, k, withName = false) {
  const r = s.readings[k];
  return h('div.row', h('span.k', withName ? link(s.link, s.name) : RKIND[k][0]), h('span.v', r.ok ? [...withTerms(h, RKIND[k][1](r)), h('span.sub', ' · ', whenEl(r.at)),
    r.ok && r.week_ago ? h('div.sub', `${r.value - r.week_ago.value >= 0 ? 'up' : 'down'} ${Math.abs(r.value - r.week_ago.value).toFixed(1)} on a week ago`) : null,
    r.disagrees ? h('div.diff', r.disagrees) : null]
    : h('span.nr', r.last_good ? `not reporting since ${fmtDate(r.last_good)} ${fmtTime(r.last_good)}` : 'not reporting')));
}

// ---------- the order of the lists ----------
// Best first: by the score at the hour shown, then the nearer place: to the
// visitor when they have shared their position on this visit, otherwise to
// the centre of the map view (red team P11: never A to Z); the name only
// breaks a tie of the same score at the same distance. Near me: nearest
// first, then by score. The choice is kept on this
// phone as a preference; the position itself is never stored, and is asked
// for only when the visitor taps "Near me".
let sortBy = store.get('nvr-hot-sort', 'best') === 'near' ? 'near' : 'best';
let here = null, hereNote = '';
const milesTo = (lat, lon) => {
  if (!here) return null;
  const r = Math.PI / 180, a = Math.sin((lat - here.lat) * r / 2) ** 2 + Math.cos(here.lat * r) * Math.cos(lat * r) * Math.sin((lon - here.lon) * r / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
};
const zoneCentre = z => { const p = placeById(z.id); if (p) return [p.lat, p.lon]; const c = []; (function walk(x) { if (typeof x[0] === 'number') c.push(x); else x.forEach(walk); })(z.geometry.coordinates); return [c.reduce((a, x) => a + x[1], 0) / c.length, c.reduce((a, x) => a + x[0], 0) / c.length]; };
// The distance a list is ordered by: from the visitor, else from the map's centre.
// Before the map has drawn: where it will open (the remembered view, else the Bay's middle).
const viewCentre = () => { const B = groupView(); return map?.getCenter() || (Array.isArray(saved.center) && saved.center.every(Number.isFinite) && !LINK_SPOT && !LINK_REGION ? { lng: saved.center[0], lat: saved.center[1] } : { lng: (B[0][0] + B[1][0]) / 2, lat: (B[0][1] + B[1][1]) / 2 }); };
const centreMiles = (lat, lon) => { const c = viewCentre(); const r = Math.PI / 180, a = Math.sin((lat - c.lat) * r / 2) ** 2 + Math.cos(c.lat * r) * Math.cos(lat * r) * Math.sin((lon - c.lng) * r / 2) ** 2; return 2 * 3958.8 * Math.asin(Math.sqrt(a)); };
const distOf = x => (x.d !== undefined ? x.d : (x.d = here ? milesTo(...x.at) : centreMiles(...x.at)));
const byOrder = (a, b) => { distOf(a); distOf(b); return compareBy(sortBy === 'near' && here ? 'near' : 'best')(a, b); };
const orderSpots = (ids, i = hour) => ids.map(id => { const p = placeById(id), rs = rateById(id), s = rs?.sc[i] ?? null; return { id, name: p.name, at: [p.lat, p.lon], s, w: gradeNum(s, i, partAt(rs, i)), pt: partAt(rs, i) }; }).sort(byOrder).map(x => x.id);
const fmtMiles = d => (d == null ? null : `${d < 10 ? d.toFixed(1) : Math.round(d)} mi`);
function renderSort() {
  for (const b of document.querySelectorAll('[data-sort]')) b.setAttribute('aria-pressed', String(b.dataset.sort === (sortBy === 'near' && here ? 'near' : 'best')));
  const best = !(sortBy === 'near' && here);
  const n = $('#sort-note'); if (n) n.textContent = [hereNote, best ? (here ? 'Best first, then nearest you.' : 'Best first, then nearest the map centre.') : ''].filter(Boolean).join(' ');
}
function askNear() {
  if (!navigator.geolocation) { hereNote = 'This browser cannot share a position.'; sortBy = 'best'; renderSort(); return; }
  hereNote = 'Finding where you are…'; renderSort();
  navigator.geolocation.getCurrentPosition(pos => {
    here = { lat: pos.coords.latitude, lon: pos.coords.longitude }; hereNote = 'Nearest first. Your position is used on this visit only and never saved.';
    renderSort(); if (tab === 'spots' && !ctx) { renderLists(); renderTable(); }
  }, () => {
    here = null; sortBy = 'best'; store.set('nvr-hot-sort', 'best');
    hereNote = 'Your position was not shared.';
    renderSort(); if (tab === 'spots' && !ctx) { renderLists(); renderTable(); }
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
}
// A returning visitor who chose Near me: the position is read again only if
// the browser already allows it (no prompt); otherwise the lists stay best
// first until they tap Near me.
function resumeNear() {
  if (sortBy !== 'near' || !navigator.permissions?.query || !navigator.geolocation) return;
  navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') askNear(); }).catch(() => {});
}

// ---------- wind and warnings beside a rating ----------
// Neither changes a score: no approved rule says how they should. A warning
// is the Weather Service's own, in force for the place's own marine zone
// (marine-zones.json); "Strong wind", "Gusts" and "Waves" are the place's
// own hourly forecast at or above the settings in rules/conditions.json
// (approved by both owners and checked against the Weather Service's
// criteria, 15 Dec 2026).
let COND = null, MZ = null;
// A place's own marine zone, by marine-zones.json's rule for every group:
// the zone it is in, else the zone whose edge is nearest, if within 5 miles
// (tools/build-marine-zones.mjs NEAR_MILES). Null when no zone covers it.
const zoneOf = id => MZ?.place?.[id] || null;
// A place beyond every zone's near distance, in a group other than Maryland
// (strictZones): its card says no marine warnings are issued there.
const noZone = id => strictZones() && !!MZ && !zoneOf(id);
const NO_ZONE = 'No Weather Service marine zone covers this water, so no marine warnings are issued here.';
// The regulation lines for a place (places file `notes`, worded in its
// `warnings`): a regulated area the place is in that is not a reason to
// leave it out, such as the Hampton Roads Regulated Navigation Area.
const ruleNotes = p => (p?.notes || []).map(n => places?.warnings?.[n]).filter(Boolean);
function warningsFor(id, i = hour) {
  const z = zoneOf(id);
  if (!z || !report?.alerts || !R) return [];
  if (i == null) return [];
  const t = Math.max(Date.parse(R.hours[i]), Date.now());
  return alertsInForce(report.alerts, t).filter(a => (a.zones || []).includes(z))
    .sort((a, b) => (/Warning/.test(b.event) ? 1 : 0) - (/Warning/.test(a.event) ? 1 : 0));
}
// The note beside a grade when, since the rating, a newer reading from the
// station the rating used would score that factor lower by the same rules
// (score.js band), or a warning that was not in the update now covers the
// place (live.js worksAgainst; owners, 18 Dec 2026). The grade is never
// changed; with nothing working against it, there is no note.
function sinceNote(p, rs, i = hour) {
  if (!rs || i == null || !report?.live || !rated) return null;
  return worksAgainst({ base: rated, shown: report, rs, rules, zone: zoneOf(p.id), t: Math.max(Date.parse(R.hours[i]), Date.now()), seasonal: { spot: p, ratings: R, day: dayAt(i) } });
}
// "marine zone ANZ542 (Patuxent River to Broomes Island MD)", and for a
// place outside every zone's shape, "the nearest marine zone, ... 1.7 mi away".
const zoneLine = id => { const z = MZ.place[id], n = MZ.near?.[id]; return `${n != null ? 'the nearest marine zone, ' : 'marine zone '}${z} (${MZ.zones[z]})${n != null ? (n < 0.1 ? ', at its edge' : `, ${n} mi away`) : ''}`; };
// Which of the wind, gust and wave settings the place's forecast reaches
// (score.js conditionFlags): wind 18 kn and waves 4 ft are the Weather
// Service's small craft numbers, gusts 25 kn NVR's own.
const windFlags = r => conditionFlags(r, COND, sp);
// The short flag beside a grade: the warning's own name, else the first of
// "Strong wind: 19 kn", "Gusts 26 kn" or "Waves 4 ft+" that the place's
// forecast for the hour reaches, once it has loaded.
function flagEl(id, i = hour) {
  const el = h('span.flag', { hidden: true });
  const w = warningsFor(id, i);
  if (w.length) { el.textContent = w[0].event; el.hidden = false; return el; }
  if (i == null || rateById(id)?.sc[i] == null || !COND) return el;
  fc.rowAt(id, R.hours[i]).then(r => { const f = windFlags(r); if (f.length) { el.textContent = f[0].flag; el.title = f.map(x => x.line).join('. '); el.hidden = false; } }).catch(() => {});
  return el;
}
const sp = v => `${Math.round(fc.settings.speed(v))} ${fc.settings.su()}`;
const windText = r => [r.wspd != null ? `wind ${compass(r.wdir)} ${sp(r.wspd)}`.replace('  ', ' ') : null, r.gust != null ? `gusts ${sp(r.gust)}` : null, r.wave != null ? `waves ${r.wave.toFixed(1)} ft` : null].filter(Boolean).join(', ');

// ---------- lists and the detail sheet ----------
// The reasons for a rating at hour i. Measured times come marked (when.js
// mark) so the lists can show how long ago each was measured.
const explainAt = (p, rs, i) => { const c = ctxFor(p, rs, i); return explain(scoreAt(p, rules, c, Date.parse(R.hours[i])), c, fmtTime, { when: mark, ...(isNowHour(i) ? { now: Date.now() } : {}) }); };
function oneLine(p, rs, i) {
  if (i == null) return noRatingText();
  if (rs.sc[i] == null) return gateReason(p, i) || (rs.nr ? `Not rated: ${notRatedText(p, rs)}` : 'Not rated');
  if (partAt(rs, i)) return partialLine(p, rs, i);
  const ex = explainAt(p, rs, i);
  return (ex.helps.slice(0, 2).join(' · ') || ex.hurts[0] || '');
}
// "Partial: no measured water temperature within 15 miles. Rated on
// structure, tide and light", from the place's own rating at that hour,
// with the set-aside reading named where one was (notRatedText).
function partialLine(p, rs, i) {
  const r = scoreAt(p, rules, ctxFor(p, rs, i), Date.parse(R.hours[i]));
  if (!r.partial) return '';
  return partialText(notRatedText(p, { nr: r.partial }), r.basis);
}
function spotRow(id, i = hour, extra = null) {
  const p = placeById(id), rs = rateById(id);
  if (!p) return null;
  const s = rs?.sc[i], d = fmtMiles(milesTo(p.lat, p.lon));
  return h('li', h('button', { type: 'button', 'data-spot': id },
    h('span.nm', p.name), wordTag(s ?? null, i, partAt(rs, i)), flagEl(id, i),
    h('span.rs', ...withAges(h, `${d ? `${d} · ` : ''}${TYPE[p.type]} · ${REGION[p.region]}${rs ? ` · ${oneLine(p, rs, i)}` : ` · ${rules.name} is not rated in this part of the Bay`}`)), extra ? h('span.rs', extra) : null));
}
// A place's best window on the day the bar is on (red team P10): "was"
// only once it has ended, "now, until ..." inside it, and a window ahead
// names its day when it is not today. With the word when asked.
function bestOf(rs, i = hour) {
  if (i == null) return null;
  const d = Math.floor(i / 18) * 18;
  return { bw: bestWindow(R.hours, rs.sc, rules, d, d + 18, cutAt(d), rs.pa, capsFor(capsNow(), regionOfRating(rs))), dayIso: R.hours[d] };
}
function windowText(b, withWord = false) {
  if (!b) return null;
  const { bw, dayIso } = b, today = YMD_F.format(new Date(dayIso)) === mdToday();
  if (!bw) return `Nothing rated Fair or better ${today ? 'today' : `on ${fmtDay(dayIso)}`}`;
  // A partial word says so: "Best window ..., Good (partial)".
  const now = Date.now(), a = Date.parse(bw.from), z = Date.parse(bw.to), w = withWord ? `, ${WORD_LABEL[bw.word]}${bw.partial ? ' (partial)' : ''}` : '';
  if (now >= z) return `Best window was ${today ? '' : `${fmtDay(bw.from)} `}${span2(bw.from, bw.to)}${w}`;
  if (now >= a) return `In its best window now, until ${fmtTime(bw.to)}${w}`;
  if (!today) return `Best window ${fmtDay(bw.from)}: ${span2(bw.from, bw.to)}${w}`;
  const m = Math.round((a - now) / 60000);
  // The wait never breaks across two lines (no lone "min").
  return `Best window today: ${span2(bw.from, bw.to)}${w}, starts in ${m >= 60 ? `${Math.floor(m / 60)}\u00a0h\u00a0${m % 60}\u00a0min` : `${m}\u00a0min`}`;
}
function changeLine(rs) {
  // Yesterday's best is named with yesterday's grades; without them (days
  // kept before grades by the day's spread) nothing is said.
  // A partial word says so ("Yesterday Good (partial), today Fair").
  // Yesterday's word is the one the update worked out with yesterday's own
  // hour caps (ydw); older files without it grade the kept score.
  if (rs?.yd == null || rs.peak == null || (R.grade_spread && !R.yd_cut && !rs.ydw)) return null;
  const pk = peakOf(rs.sc, rs.pa, rules, 0, Math.min(18, R.hours.length), cutAt(0), capsFor(capsNow(), regionOfRating(rs)));
  if (!pk) return null;
  const a = rs.ydw || gradeAt(rs.yd, rules, R.yd_cut || null, !!rs.ydp), b = pk.word;
  const say = (w, p) => `${WORD_LABEL[w]}${p ? ' (partial)' : ''}`, ya = say(a, !!rs.ydp), tb = say(b, pk.partial);
  return ya === tb ? `Same as yesterday (${tb})` : `Yesterday ${ya}, today ${tb}`;
}
function renderLists() {
  const top = $('#top'); top.replaceChildren();
  const t = barAt();
  // After the evening update the list opens on tomorrow morning (red team
  // P10, plan 1h): "Top spots, Tue morning".
  const when = hour == null ? `, ${fmtDay(t)} ${fmtTime(t)}` : ti === 0 ? ' now' : t === morning ? `, ${fmtDay(t)} morning` : `, ${fmtDay(t)} ${fmtTime(t)} (forecast)`;
  $('#top-head').textContent = `${sortBy === 'near' && here ? 'Nearest rated spots' : 'Top spots'}${when}${region === 'all' ? '' : ` · ${REGION[region]}`}`;
  renderSort();
  const mb = $('#mine-box'), ml = $('#mine'); ml.replaceChildren();
  if (hour == null) {
    // No rating at this hour (night, or past the last rated day): say so,
    // never another hour's list.
    const nx = nextRated();
    top.append(h('li.sub', noRatingText()), nx != null ? h('li', h('button.back', { type: 'button', 'data-goto': String(nx) }, `Show ${fmtDay(TL[nx])} ${fmtTime(TL[nx])}`)) : null);
    const ids = [...mine].filter(id => placeById(id));
    mb.hidden = !ids.length;
    for (const id of ids) ml.append(spotRow(id, null));
    return;
  }
  const ranked = orderSpots(R.spots.filter(s => s.sc[hour] != null && placeById(s.id) && (region === 'all' || placeById(s.id).region === region)).map(s => s.id)).map(rateById);
  if (!ranked.length) {
    top.append(h('li.sub', nothingWhy(region)),
      rules.page_link ? h('li', link(rules.page_link.link, rules.page_link.text)) : null,
      h('li.sub', 'Try another species: ', h('button.back', { type: 'button', 'data-open-species': '' }, 'choose species')));
  } else for (const s of ranked.slice(0, 10)) top.append(spotRow(s.id, hour, windowText(bestOf(s))));
  const ids = orderSpots([...mine].filter(id => placeById(id)));
  mb.hidden = !ids.length;
  for (const id of ids) { const rs = rateById(id); ml.append(spotRow(id, hour, rs ? [windowText(bestOf(rs)), changeLine(rs)].filter(Boolean).join(' · ') : null)); }
}
// Why nothing at all is rated for the hour shown (the season, the striped
// bass calendar), said plainly so an empty map is never left unexplained.
function nothingWhy(rg = 'all') {
  const g = R.gate[dayAt(hour)];
  const lines = [...new Set(Object.values(g?.regions || {}).filter(x => x.line && x.status !== 'not_rated').map(x => x.line))];
  return !g?.in_season ? notYetText(hour) : lines.length ? lines.join(' ') : rg === 'all' ? `Nothing rated for ${fishName(rules.name)} at this hour: no place has the data needed.` : `Nothing rated today in the ${REGION[rg]}.`;
}
// Why there is no rating at the bar's hour.
function noRatingText(t = barAt()) {
  const last = Date.parse(R.hours[R.hours.length - 1]);
  if (t > last) return `No ratings this far ahead: they run to ${fmtDay(last)} ${fmtTime(last)}.`;
  return `No ratings at ${fmtTime(t)}: ratings run from 4 am to 9 pm each day.`;
}
const nextRated = () => { for (let i = ti + 1; i < TL.length; i++) if (hourFor(TL[i]) != null) return i; return null; };
function renderDetail() { if (ctx) renderCtx(); }
function backBtn() { return h('button.back', { type: 'button', 'data-back': '' }, `‹ Back to ${tab[0].toUpperCase()}${tab.slice(1)}`); }
// keepFc (the hourly re-read): a buoy's kept table gets its newest measured
// readings; every open table is kept as it is anyway (below).
function renderCtx({ keepFc = false } = {}) {
  const box = $('#ctx');
  // A forecast table already open for the same place is kept as it is (its
  // scroll, its chosen hour): the time bar moving never draws it again.
  const oldFc = new Map([...box.querySelectorAll('section.fc[data-fc]')].map(el => [el.dataset.fc, { el, x: el.querySelector('.fcs-wrap')?.scrollLeft }]));
  const fcSection = (pid, o) => {
    const k = oldFc.get(pid);
    if (!k) return fc.section(pid, o);
    if (keepFc) fc.refreshHead(k.el);
    requestAnimationFrame(() => { const w = k.el.querySelector('.fcs-wrap'); if (w && k.x != null && Math.abs(w.scrollLeft - k.x) > 1) w.scrollLeft = k.x; });
    return k.el;
  };
  box.replaceChildren(backBtn());
  if (ctx.kind === 'station' && ctx.id && isBuoy(ctx.id)) {
    // A buoy: its newest measured reading on top, its forecast table below.
    const s = stationById(ctx.id);
    box.append(h('h3', s?.name || `NOAA buoy ${ctx.id}`), h('p.sub', `NOAA buoy ${ctx.id}. Not for navigation.`),
      fcSection(`buoy:${ctx.id}`, { buoy: ctx.id }), fcActs({ kind: 'buoy', id: ctx.id }));
    return;
  }
  if (ctx.kind === 'station') {
    box.append(...stationView(ctx.id, ctx.key), h('p.sub', 'Readings are the station\'s own numbers, with the time measured. Not for navigation.'));
    return;
  }
  if (ctx.kind === 'point') {
    // A point on the water: the forecast for exactly its squares (the same
    // squares as its tap card).
    box.append(h('h3', 'A point on the water'), h('p.sub', `${fmtLatLon(ctx.lat, ctx.lon)}. Each forecast is the source's value for its own square of water. Not for navigation.`),
      fcSection(fcPid(ctx), { point: { lat: ctx.lat, lon: ctx.lon } }), fcActs({ kind: 'point', lat: ctx.lat, lon: ctx.lon }));
    return;
  }
  if (ctx.kind === 'join') return box.append(...joinView());
  const p = placeById(ctx.id), rs = rateById(ctx.id);
  if (!p) return box.append(h('p.sub', 'This place is not on today\'s map.'));
  const i = hour, s = i == null ? null : rs?.sc[i], dm = fmtMiles(milesTo(p.lat, p.lon));
  const part = s != null && partAt(rs, i);
  const since = s != null ? sinceNote(p, rs, i) : null;
  box.append(h('div.head', h('h3', p.name), wordTag(s ?? null, i, part), flagEl(p.id, i), since ? h('p.since', { 'data-since': '' }, ...withAges(h, since.text)) : null));
  box.append(h('p.sub', `${TYPE[p.type]} · ${REGION[p.region]}${dm ? ` · ${dm} from you` : ''} · ${rules.name} · ${fmtDay(barAt())} ${fmtTime(barAt())}${ti > 0 ? ' (forecast)' : ' (now)'}`), ...(s != null ? [meter(s, i, part)] : []));
  // A partial rating says so first, with what it lacks and what it rests on.
  if (part) {
    box.append(h('p.partial-note', ...withAges(h, `${partialLine(p, rs, i)}. A partial rating is never better than ${WORD_LABEL[R.partial?.cap || 'good']}, nor better than the best place with its full data in the ${REGION[p.region] || 'same part of the Bay'} this hour (on the whole Bay when it has none). Places rated on partial data come after every place with its full data.`)));
    if (lacksTemperature(scoreAt(p, rules, ctxFor(p, rs, i), Date.parse(R.hours[i])).partial)) box.append(h('p.sub', TEMP_NOTE));
  }
  // Beyond every marine zone's near distance (strictZones) and the
  // regulated areas the place is in: said on every card, rated or not.
  if (noZone(p.id)) box.append(h('p.sub.nozone', NO_ZONE));
  if (s == null && ruleNotes(p).length) box.append(h('ul.hurts.notes', ...ruleNotes(p).map(x => h('li', x))));
  if (!rs) box.append(h('p', `${rules.name} is not rated in this part of the Bay in our rules.`));
  else if (i == null) {
    const nx = nextRated();
    box.append(h('p', noRatingText()), nx != null ? h('p', h('button.back', { type: 'button', 'data-goto': String(nx) }, `Show ${fmtDay(TL[nx])} ${fmtTime(TL[nx])}`)) : null);
  } else if (s == null) {
    const why = gateReason(p, i);
    const rg = seasonGate(dayAt(i), seasonKey(p));
    // The striped bass season wording, the same as the Report's, with its agency's link.
    if (why && rg?.link && why === rg.line) box.append(seasonLine(rg.line, rg.link));
    else box.append(h('p', ...withAges(h, why || `Not rated today: ${notRatedText(p, rs) || 'not enough data close enough'}.`)));
    if (!why && lacksTemperature(rs.nr)) box.append(h('p.sub', TEMP_NOTE));
    if (!why && rg?.link && rg.line) box.append(seasonLine(rg.line, rg.link));
  } else {
    const ex = explainAt(p, rs, i);
    if (ex.note) box.append(h('p', h('strong', ex.note)));
    if (ex.helps.length) box.append(h('h2', 'Working for it'), h('ul.helps', ...ex.helps.map(x => h('li', ...withTerms(h, withAges(h, x))))));
    // Warnings and the place's own wind and waves for this hour. They are
    // not part of the rating (no approved rule for them), and say so.
    const warn = warningsFor(p.id, i).map(a => `${a.event} in force${a.until ? ` until ${fmtDay(a.until)} ${fmtTime(a.until)}` : ''} (National Weather Service, ${zoneLine(p.id)}; not part of the rating)`);
    const hurts = [...(since ? [since.text] : []), ...ex.hurts, ...warn, ...ruleNotes(p).map(x => `${x} Not part of the rating.`)];
    const againstHead = h('h2', 'Working against it'), againstList = h('ul.hurts', ...hurts.map(x => h('li', ...withTerms(h, withAges(h, x))))), windLine = h('p.sub.wind', { hidden: true });
    if (!hurts.length) { againstHead.hidden = true; againstList.hidden = true; }
    box.append(againstHead, againstList, windLine);
    fc.rowAt(p.id, R.hours[i]).then(r => {
      if (!box.isConnected) return;
      if (!r || !windText(r)) { windLine.textContent = `Wind and waves: no forecast for ${fmtTime(R.hours[i])} in the Weather Service's grid for this place.`; windLine.hidden = false; return; }
      const text = `forecast ${windText(r)} at ${fmtTime(R.hours[i])} (the place's own forecast, below; not part of the rating)`;
      const f = windFlags(r);
      // One line for each setting reached, naming whose number it is; the
      // place's whole forecast for the hour stays on the line under them.
      if (f.length) { for (const x of f) againstList.append(h('li', `${x.line}; not part of the rating`)); againstHead.hidden = false; againstList.hidden = false; }
      windLine.textContent = `Wind and waves: ${text}.`; windLine.hidden = false;
    }).catch(() => {});
    const day = dayAt(i);
    // The striped bass season wording, the same as the Report's (red team P35).
    const rg = seasonGate(day, seasonKey(p));
    if (rg?.line && rg.link) box.append(seasonLine(rg.line, rg.link));
  }
  if (rs && i != null) {
    box.append(h('p', h('strong', windowText(bestOf(rs, i), true))));
    const ch = changeLine(rs); if (ch) box.append(h('p.sub', ch));
  }
  const sources = [];
  if (rs?.temp) { const r = stationReading(rs.temp, 'water_temperature'); if (r) sources.push(h('li', 'Water temperature: ', link(r.link, r.name), `, ${r.miles} mi away, measured `, whenEl(r.at))); }
  if (rs?.sal) { const r = stationReading(rs.sal, 'salinity'); if (r) sources.push(h('li', 'Salinity: ', link(r.link, r.name), `, ${r.miles} mi away, measured `, whenEl(r.at))); }
  if (p.tide_station) sources.push(h('li', `Tide: NOAA predictions for ${p.tide_station.name}, ${p.tide_station.miles} mi away${rs?.tide ? '' : ' (not available today)'}`));
  if (p.current_station) sources.push(h('li', `Current: NOAA predictions for ${p.current_station.name}, ${p.current_station.miles} mi away${rs?.cur ? '' : ' (not available today)'}`));
  else sources.push(h('li', `Current: no NOAA current prediction within ${rules.factors?.current?.max_miles ?? 8} miles`));
  if (MZ) sources.push(h('li', noZone(p.id) ? `Warnings: ${NO_ZONE}` : MZ.place[p.id] ? `Warnings: National Weather Service, ${zoneLine(p.id)}` : 'Warnings: no Weather Service marine zone within 5 miles of this place, so none is shown; check the forecast for the nearest shore'));
  sources.push(h('li', `Chart: ${p.depth_ft?.[0] != null ? `${p.depth_ft[0]}${p.depth_ft[1] != null ? `–${p.depth_ft[1]}` : '+'} ft charted depth` : 'depth not charted here'}${p.edge_ft ? `, ${p.edge_ft} ft change in charted depth within 300 m` : ''}. ${p.source}.`));
  box.append(h('h2', 'Where the numbers come from'), h('ul.sub', ...sources));
  box.append(fcSection(p.id));
  const isMine = mine.has(p.id);
  box.append(h('div.acts',
    h(`button${isMine ? '' : '.gold'}`, { type: 'button', 'data-mine': p.id, 'aria-pressed': String(isMine) }, isMine ? 'Saved in My spots' : 'Save to My spots'),
    h('button', { type: 'button', 'data-share': p.id }, 'Share'),
    h('button', { type: 'button', 'data-fly': p.id }, 'Show on map')));
  box.append(h('p.sub', 'A rating is NVR\'s model, not a measurement and not a promise of fish. Not for navigation.'));
}
function select(id, { fly = true } = {}) {
  if (selected !== id) motion.pulse($('#ctx'), 'ctx-in');
  selected = id; ctx = { kind: 'spot', id }; $('#ctx').replaceChildren(); renderPanel(); refreshMap();
  if (viewTracked) rememberFc({ kind: 'spot', id });
  if (fly) { const p = placeById(id); flyNear([p.lon, p.lat], p.type === 'ground' ? 11 : 12.5); }
  $('#sheet-body').scrollTop = 0;
}
// Opened afresh: nothing of what was open before is kept (renderCtx keeps
// a forecast table only while the same thing stays open).
function openCtx(c) { motion.pulse($('#ctx'), 'ctx-in'); ctx = c; selected = c.kind === 'spot' ? c.id : null; $('#ctx').replaceChildren(); renderPanel(); refreshMap(); $('#sheet-body').scrollTop = 0; }

// ---------- the forecast table: a buoy, a point, the Forecast button ----------
const stationById = id => { for (const g of report?.regions || []) for (const x of g.stations) if (x.id === id) return x; return null; };
const posOfId = id => { const s = stationById(id); return s ? posOf(s) : null; };
const fmtLatLon = (lat, lon) => `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'E' : 'W'}`;
const fcPid = t => (t.kind === 'buoy' ? `buoy:${t.id}` : `pt:${(+t.lat).toFixed(4)},${(+t.lon).toFixed(4)}`);
const fcHash = t => (t.kind === 'buoy' ? `buoy:${t.id}` : `${(+t.lat).toFixed(4)},${(+t.lon).toFixed(4)}`);
// The last place whose forecast was opened, kept on this device for the
// Forecast button (a spot, a buoy or a point; never the visitor's position).
const FC_LAST = 'nvr-hot-fc-last';
function rememberFc(t) { store.set(FC_LAST, t.kind === 'point' ? { kind: 'point', lat: +(+t.lat).toFixed(4), lon: +(+t.lon).toFixed(4) } : { kind: t.kind, id: t.id }); }
// Open a forecast table: a buoy's or a point's in the panel (the bottom
// sheet, raised, on a phone; the side panel on a wide screen), a spot's card.
function openFc(t, { remember = true } = {}) {
  if (!t || !report) return false;
  if (t.kind === 'spot') {
    if (!placeById(t.id)) return false;
    select(t.id, { fly: false }); if (!wide()) setSheet('full');
    requestAnimationFrame(() => $('#ctx section.fc')?.scrollIntoView({ block: 'start' }));
    return true;
  }
  if (t.kind === 'buoy' && !isBuoy(t.id)) return false;
  if (t.kind === 'point' && !(Number.isFinite(+t.lat) && Number.isFinite(+t.lon))) return false;
  closeTapCard(); tapPop?.remove(); tapPop = null;
  openCtx(t.kind === 'buoy' ? { kind: 'station', id: t.id } : { kind: 'point', lat: +t.lat, lon: +t.lon });
  if (!wide()) setSheet('full');
  if (remember) rememberFc(t);
  return true;
}
// A gold ring at the point whose table is open.
let pointMark = null;
function syncPointMark() {
  if (!map || typeof maplibregl === 'undefined') return;
  if (ctx?.kind !== 'point') { pointMark?.remove(); pointMark = null; return; }
  if (!pointMark) pointMark = new maplibregl.Marker({ element: h('div.tapring', { 'aria-hidden': 'true' }) });
  pointMark.setLngLat([ctx.lon, ctx.lat]).addTo(map);
}
// Share and Show on map, under a buoy's or a point's table.
function fcActs(t) {
  return h('div.acts', h('button', { type: 'button', 'data-fcshare': fcHash(t) }, 'Share'), h('button', { type: 'button', 'data-fcfly': fcHash(t) }, 'Show on map'), h('span.sub.fcshared', { role: 'status' }));
}
async function shareFc(v, btn) {
  const t = parseFcLink(v); if (!t) return;
  const rg = t.kind === 'buoy' ? report.regions.find(g => g.stations.some(s => s.id === t.id))?.id : (region !== 'all' ? region : homeRegion());
  const url = `https://nvrbaits.com/#fc=${encodeURIComponent(v)}${GROUP.id !== firstGroup().id && rg ? `&region=${encodeURIComponent(rg)}` : ''}`;
  const title = t.kind === 'buoy' ? `${stationById(t.id)?.name || 'Buoy'}: NVR Hot Map forecast` : 'NVR Hot Map forecast';
  if (navigator.share) { try { await navigator.share({ title, url }); return; } catch { /* cancelled */ } }
  let ok = false; try { await navigator.clipboard?.writeText(url); ok = !!navigator.clipboard; } catch { /* not allowed */ }
  const st = btn?.parentElement?.querySelector('.fcshared'); if (st) st.textContent = ok ? ' Link copied.' : ` ${url}`;
}
// The Forecast button: the visitor's position if they shared it on this
// visit, else the last place opened, else the reporting buoy nearest the
// middle of the map.
async function forecastButton() {
  if (here && openFc({ kind: 'point', lat: here.lat, lon: here.lon }, { remember: false })) return;
  const last = store.get(FC_LAST, null);
  if (last && typeof last === 'object' && openFc(last)) return;
  await fc.loadMeasured();
  const c = viewCentre(), n = fc.nearestReporting(c.lat, c.lng, Infinity);
  if (n?.rep && openFc({ kind: 'buoy', id: n.rep.id })) return;
  $('#banners').append(pill('info', fc.measured() ? 'No buoy is reporting in this part of the Bay. Tap the water for its forecast.' : 'No signal. Tap the water, a buoy or a spot opened before for its forecast.'));
}

// ---------- find a place (red team P18) ----------
// Search the named spots (places.json, with the landmark names above) and
// the place names on the map (USGS GNIS, labels.json). A spot opens; a place
// name flies there and opens the nearest spot within 5 miles, if any.
let gnis = null;
const norm = t => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const ALIAS = new Map(LANDMARKS.flatMap(([id, name, more = []]) => [name, ...more].map(n => [norm(n), id])));
const loadGnis = () => gnis || (gnis = fetch(gfile('labels')).then(r => r.json()).then(j => j.features.map(f => ({ name: f.properties.name, kind: f.properties.kind, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }))).catch(() => []));
const miles = (a, b) => { const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2; return 2 * 3958.8 * Math.asin(Math.sqrt(x)); };
// Short forms, read both ways: "Pt" and "Pt." are Point; "St" and "St." are
// Saint, as on every name on this map with one (St. Michaels, St. Charles).
// The query is also tried as typed, so "st" still finds Stony Creek.
const ABBR = { pt: 'point', st: 'saint' };
const expand = t => t.split(' ').map(w => ABBR[w] || w).join(' ');
async function findPlaces(q) {
  const n0 = norm(q); if (n0.length < 2) return [];
  const ns = [...new Set([n0, expand(n0)])];
  const score1 = (m, n) => (m === n ? 0 : m.startsWith(n) ? 1 : m.split(' ').some(w => w.startsWith(n)) ? 2 : m.includes(n) ? 3 : -1);
  const score = name => { const m = expand(norm(name)); const ks = ns.map(n => score1(m, n)).filter(k => k >= 0); return ks.length ? Math.min(...ks) : -1; };
  const out = [];
  for (const [k0, id] of ALIAS) { const k = expand(k0), n = ns.find(x => k.includes(x)); if (n != null && placeById(id) && !out.some(o => o.spot === id)) out.push({ k: k.startsWith(n) ? 0 : 1, spot: id, name: LANDMARKS.find(l => l[0] === id)[1], sub: placeById(id).name }); }
  for (const p of places.spots) { const k = score(p.name); if (k >= 0 && !out.some(o => o.spot === p.id)) out.push({ k: k + 0.5, spot: p.id, name: p.name, sub: `${TYPE[p.type]} · ${REGION[p.region]}` }); }
  // A place name says which part of the Bay it is in (names repeat: there
  // is a Kent Island in Delaware too), and those away from the rated water
  // come last.
  for (const g of await loadGnis()) {
    const k = score(g.name); if (k < 0) continue;
    const near = nearestSpot(g);
    out.push({ k: k + (near ? 0.7 : 1.9), ll: [g.lon, g.lat], name: g.name, sub: near ? `Place name (USGS) · ${REGION[near.p.region]}` : 'Place name (USGS) · away from the rated water' });
  }
  return out.sort((a, b) => a.k - b.k || a.name.localeCompare(b.name)).slice(0, 8);
}
const nearestSpot = at => places.spots.map(p => ({ p, d: miles(at, p) })).filter(x => x.d <= 5).sort((a, b) => a.d - b.d)[0] || null;
let findSeq = 0;
$('#find-q').addEventListener('input', async e => {
  const seq = ++findSeq, q = e.target.value, list = $('#find-list');
  const res = await findPlaces(q);
  if (seq !== findSeq) return;
  list.replaceChildren(...res.map(r => h('li', h('button', { type: 'button', ...(r.spot ? { 'data-find-spot': r.spot } : { 'data-find-ll': r.ll.join(','), 'data-find-name': r.name }) }, h('span.nm', r.name), h('span.sub', ` · ${r.sub}`)))));
  list.hidden = !res.length;
  $('#find-note').textContent = norm(q).length >= 2 && !res.length ? 'No place by that name on the map.' : '';
});
// On a phone, typing a place raises the sheet to full and keeps the box
// near its top, so the results show below it; with an on-screen keyboard
// (visualViewport), the sheet's list gets room to scroll above the keyboard.
function findInView() {
  const q = $('#find-q'), body = $('#sheet-body');
  if (wide() || document.activeElement !== q) return;
  const vv = window.visualViewport, kb = vv ? Math.max(0, innerHeight - vv.height - vv.offsetTop) : 0;
  body.style.paddingBottom = kb ? `${kb + 16}px` : '';
  body.scrollTop += q.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
}
$('#find-q').addEventListener('focus', () => {
  if (wide()) return;
  if (sheet !== 'full') setSheet('full');
  setTimeout(findInView, 300);
});
$('#find-q').addEventListener('blur', () => { $('#sheet-body').style.paddingBottom = ''; });
$('#find-q').addEventListener('input', () => setTimeout(findInView, 0));
window.visualViewport?.addEventListener('resize', findInView);
$('#find-list').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $('#find-list').hidden = true; $('#find-q').value = '';
  if (b.dataset.findSpot) { select(b.dataset.findSpot); setSheet('half'); return; }
  const [lon, lat] = b.dataset.findLl.split(',').map(Number), at = { lat, lon };
  const near = nearestSpot(at);
  if (near) { select(near.p.id, { fly: false }); setSheet('half'); $('#find-note').textContent = `Nearest spot to ${b.dataset.findName}: ${near.p.name}, ${near.d.toFixed(1)} mi.`; }
  else $('#find-note').textContent = `No named spot within 5 miles of ${b.dataset.findName}.`;
  map?.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 11.5), speed: 1.6 });
});

// ---------- every place, as a list (screen readers, keyboards) ----------
function renderTable() {
  const at = i => (hour == null ? null : i);
  const rows = places.spots.filter(p => region === 'all' || p.region === region).map(p => { const rs = rateById(p.id), s = at(rs?.sc[hour]) ?? null; return { p, rs, name: p.name, at: [p.lat, p.lon], s, w: gradeNum(s, hour, partAt(rs)), pt: partAt(rs) }; }).sort(byOrder);
  const shown = showAll ? rows : rows.slice(0, 60);
  const zones = places.zones.filter(z => region === 'all' || z.region === region).map(z => { const zr = indexOf(R.zones).get(z.id), s = at(zr?.sc[hour]) ?? null; return { z, s, w: gradeNum(s, hour, partAt(zr)), pt: partAt(zr), name: z.name, at: zoneCentre(z) }; }).sort(byOrder);
  $('#list-sub').textContent = `${rules.name}, ${fmtDay(barAt())} ${fmtTime(barAt())}${ti > 0 ? ' (forecast)' : ''}${region === 'all' ? '' : `, ${REGION[region]}`}. ${hour == null ? `${noRatingText()} ` : ''}${zones.length} zones and ${rows.length} places${rows.length > shown.length ? `; the best ${shown.length} places shown` : ''}.`;
  $('#list-body').replaceChildren(
    h('table', h('caption', 'Zones'), h('thead', h('tr', h('th', 'Zone'), h('th', 'Rating'))),
      h('tbody', ...zones.map(({ z, s }) => h('tr', h('td', h('button', { type: 'button', 'data-spot': z.id }, z.name), h('div.sub', [REGION[z.region], fmtMiles(here ? milesTo(...zoneCentre(z)) : null)].filter(Boolean).join(' · '))), h('td', s != null ? `${WORD_LABEL[wordOf(s, hour, partAt(indexOf(R.zones).get(z.id)))]}${partAt(indexOf(R.zones).get(z.id)) ? ' (partial)' : ''}` : 'Not rated'))))),
    h('table', h('caption', 'Places'), h('thead', h('tr', h('th', 'Place'), h('th', 'Rating'), h('th', 'Why'))),
      h('tbody', ...shown.map(({ p, rs }) => h('tr', h('td', h('button', { type: 'button', 'data-spot': p.id }, p.name), h('div.sub', [TYPE[p.type], REGION[p.region], fmtMiles(milesTo(p.lat, p.lon))].filter(Boolean).join(' · '))),
        h('td', hour != null && rs?.sc[hour] != null ? `${WORD_LABEL[wordOf(rs.sc[hour], hour, partAt(rs))]}${partAt(rs) ? ' (partial)' : ''}` : 'Not rated', flagEl(p.id, hour)), h('td.sub', ...withAges(h, rs ? oneLine(p, rs, hour) : `${rules.name} is not rated here`)))))),
    ...(rows.length > shown.length ? [h('button.back', { type: 'button', 'data-showall': '' }, `Show all ${rows.length} places`)] : []));
}

// ---------- the one time bar ----------
// Every hour from the current one to the end of what the ratings or the
// forecast cover. One bar drives everything shown (red team P13, P30): the
// heat and dots, the lists, the open spot, the forecast layer and its
// numbers, the strip, the station labels, the Conditions cards and the tap
// card. The current hour shows the latest measurements with their time;
// later hours show forecasts and predictions, labelled. Where a part has
// nothing for the hour (no rating at night, no forecast frame), that part
// says so; another hour's data never stands in.
const HOUR = 3600000;
let TL = [], ti = 0, morning = null, playing = null;
const hourStart = (t = Date.now()) => Math.floor(t / HOUR) * HOUR;
const barAt = () => TL[ti];
const ratingAt = new Map();
const hourFor = t => (t == null ? null : ratingAt.get(t) ?? null);
const isNowHour = i => i != null && Date.parse(R.hours[i]) === TL[0];
function buildTimeline() {
  ratingAt.clear(); R.hours.forEach((x, i) => ratingAt.set(Date.parse(x), i));
  const a = hourStart(), keep = TL[ti];
  const b = Math.max(a, Date.parse(R.hours[R.hours.length - 1]), fc.lastHour() ?? a);
  TL = []; for (let t = a; t <= b; t += HOUR) TL.push(t);
  ti = keep != null && TL.includes(keep) ? TL.indexOf(keep) : 0;
  hour = hourFor(TL[ti]);
}
// Where the bar opens (plan 1h), by the Maryland clock, not by which update
// the data came from: after 7:45 pm (the evening update's time) or at night
// with no rating for the hour (after 9 pm, before 4 am), the next 6 am that
// is rated: "Top spots, Tue morning". In the day, the current hour; if it
// has no rating, the first rated hour later that day. So a morning visit
// whose 4:30 am update did not come in still opens on now, and the update
// line says the update is late (red team P10).
const MDHM_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const mdMinutes = t => { const p = Object.fromEntries(MDHM_F.formatToParts(new Date(t)).map(x => [x.type, x.value])); return (Number(p.hour) % 24) * 60 + Number(p.minute); };
function openingHour(now = Date.now()) {
  const m = mdMinutes(now), night = m >= 19 * 60 + 45 || m < 4 * 60;
  if (!night) {
    if (hourFor(TL[0]) != null) return;
    const day = YMD_F.format(new Date(now));
    const k = TL.findIndex((t, n) => n > 0 && YMD_F.format(new Date(t)) === day && hourFor(t) != null);
    if (k > 0) { ti = k; morning = null; hour = hourFor(TL[k]); return; }
  }
  const i = TL.findIndex((t, n) => n > 0 && mdHour(t) === 6 && hourFor(t) != null);
  if (i > 0) { ti = i; morning = TL[i]; hour = hourFor(TL[i]); }
}
function renderBar() {
  if (report) renderUpd();
  const sl = $('#slider'), t = barAt();
  sl.max = String(TL.length - 1); sl.value = String(ti);
  const label = `${fmtDay(t)} ${fmtTime(t)}`;
  $('#time-label').textContent = label;
  const k = $('#time-kind');
  k.textContent = ti === 0 ? 'Now' : 'Forecast';
  k.className = `kind${ti ? ' ahead' : ''}`;
  sl.setAttribute('aria-valuetext', `${label}, ${ti === 0 ? 'now' : 'forecast'}`);
  $('#t-prev').disabled = ti === 0; $('#t-next').disabled = ti === TL.length - 1;
  renderTicks();
  const note = $('#t-note');
  // No Hot Map for this hour (night, the season, the striped bass calendar):
  // the bar says why, so the map is never empty without a reason.
  const none = hour == null ? noRatingText() : R && !R.spots.some(s => s.sc[hour] != null) ? nothingWhy() : '';
  note.textContent = none;
  note.hidden = !none;
  const play = $('#fc-play'); play.hidden = !fc.active();
  play.textContent = playing ? 'Pause' : 'Play'; play.setAttribute('aria-pressed', String(!!playing));
  requestAnimationFrame(() => document.body.style.setProperty('--tb', `${$('#timebar').offsetHeight + 8}px`));
}
// Under the slider (Corey, 15 Dec 2026, red team P15): a small tick for
// every hour and a taller one every 6 hours, "6a", "12p" and "6p" where
// they fit, and a mark and the day's name where each day starts.
let ticksFor = '';
function renderTicks() {
  const W = $('#slider').offsetWidth - 16, n = TL.length - 1 || 1, px = W / n;
  const sig = `${TL[0]}/${TL.length}/${Math.round(W)}`;
  if (sig === ticksFor || !TL.length) return; ticksFor = sig;
  const at = i => `--p:${i / n}`, out = [], days = [];
  TL.forEach((x, i) => { if (i > 0 && mdHour(x) === 0) days.push(i); });
  const first = !days.length || days[0] / n > 0.12;
  // The hour labels keep clear of the day names (about 34 px to the right of a mark).
  const taken = [...(first ? [[-12, 34]] : []), ...days.map(i => [i * px - 12, i * px + 34])];
  const step = [6, 12].find(k => k * px >= 26);
  TL.forEach((x, i) => {
    const hr = mdHour(x); if (hr === 0 && i > 0) return;
    out.push(h(`i.hk${hr % 6 === 0 ? '.h6' : ''}`, { style: at(i) }));
    if (step && hr % step === 0 && hr !== 0 && !taken.some(([a, b]) => i * px > a && i * px < b)) out.push(h('b.hl', { style: at(i) }, hr === 12 ? '12p' : hr < 12 ? `${hr}a` : `${hr - 12}p`));
  });
  for (const i of days) out.push(h('span', { style: at(i) }, fmtDay(TL[i])));
  if (first) out.unshift(h('span.first', { style: at(0) }, fmtDay(TL[0])));
  $('#ticks').replaceChildren(...out);
}
function setTi(i, { fromUser = true } = {}) {
  i = Math.max(0, Math.min(TL.length - 1, i));
  // The hour the visitor picks is kept for next time (only while it is ahead).
  if (fromUser) { morning = null; saveView({ t: i > 0 ? TL[i] : null }); }
  ti = i; hour = hourFor(TL[ti]);
  renderBar(); refreshMap(); fc.setTime(barAt());
  if (LAYERS.some(l => l.on && l.id !== 'restricted' && !l.fc)) renderMarkers();
  // An open spot's card is drawn again for the new hour; its forecast table
  // is kept as it is and only marks the new hour (renderCtx, fc.setTime).
  if (ctx?.kind === 'spot') renderCtx(); else if (!ctx && tab === 'spots') { renderLists(); renderTable(); } else if (!ctx && tab === 'conditions') renderConditions(true);
  renderPeek();
  if (!$('#fc-tap').hidden && tapAt) showTapCard(tapAt);
}
// Play runs a forecast layer forward through the hours that layer has.
function play() {
  if (playing) { clearInterval(playing); playing = null; renderBar(); return; }
  playing = setInterval(() => {
    if (!fc.active()) return play();
    let n = TL.findIndex((t, i) => i > ti && fc.hasFrame(t));
    if (n < 0) n = TL.findIndex(t => fc.hasFrame(t));
    if (n < 0) return play();
    setTi(n);
  }, 800);
  renderBar();
}
document.addEventListener('visibilitychange', () => { if (document.hidden && playing) play(); });

// ---------- species ----------
function renderSpecies() {
  const s = index.species.find(x => x.species === species);
  $('#species-btn').textContent = s ? s.name.replace(/ \(.*\)/, '') : 'Species';
  $('#species-list').replaceChildren(...index.species.map(x => h('button', { type: 'button', 'data-species': x.species, 'aria-pressed': String(x.species === species) },
    h('span', h('span.nm', x.name), h('div.st', !x.in_season ? `${NOT_YET}: ${notYetWhy(x.name, index.day)}` : x.rated ? `${x.rated} places rated today${x.partial ? ` (${x.partial} partial)` : ''}${x.top_word ? `, best ${WORD_LABEL[x.top_word]}` : ''}` : Object.values(x.regions).includes('unknown') ? `Not rated: check ${agencyList(Object.entries(x.regions).filter(([, v]) => v === 'unknown').map(([k]) => k))} rules` : 'Not rated today')),
    x.top_word ? h(`span.word.${x.top_word}`, WORD_LABEL[x.top_word]) : null)));
}
// "Maryland DNR", "Maryland DNR and PRFC": the agencies of these parts of
// the Bay (or season keys), in order, each once.
function agencyList(keys, own = false) {
  // Maryland DNR's own wording keeps its plain apostrophe, as it always had.
  const names = [...new Set(keys.map(k => agencyOf(k) || 'md-dnr'))].map(a => (own ? (a === 'md-dnr' ? 'Maryland DNR\'s' : possessive(a)) : agencyName(a))).filter(Boolean);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || (own ? 'Maryland DNR\'s' : 'Maryland DNR');
}
// The parts of the Bay whose striped bass rules are not entered for today
// (a species' index entry), else every part of the group.
const unknownParts = sp => { const u = Object.entries(sp?.regions || {}).filter(([, v]) => v === 'unknown').map(([k]) => k); return u.length ? u : GROUP.regions.map(r => r.id); };
// The How it works page for the group shown, inside the store page too.
const aboutQuery = () => { const q = new URLSearchParams(); if (EMBED) q.set('embed', 'store'); if (GROUP && GROUP.id !== firstGroup().id) q.set('group', GROUP.id); const t = q.toString(); return t ? `?${t}` : ''; };
async function loadSpecies(sp) {
  species = sp; store.set('nvr-hot-species', sp);
  const k = `${GROUP.id}/${sp}`;
  [R, rules] = await Promise.all([cache.ratings[k] ||= getJson(`${gfile('ratings')}/${sp}.json`).then(normalise), cache.rules[k] ||= getJson(`${gfile('rules')}/${sp}.json`)]);
  buildTimeline();
  $('#rules-version').textContent = `${rules.name} rules version ${rules.version} (${rules.status === 'base' ? 'base: set by NVR, not yet reviewed' : rules.status === 'proposed' ? 'proposed, waiting for both owners\' approval' : rules.status}${rules.reviewed_by?.length ? `, reviewed by ${rules.reviewed_by.join(' and ')}` : ''}).${rules.review_note ? ` ${rules.review_note}` : ''}`;
  $('#rules-link').href = `about.html${aboutQuery()}#rules-${sp}`;
  renderSpecies(); renderBar(); refreshMap(); if (report) { renderPanel(); renderBanners(); }
}

// Scores arrive as whole numbers out of 100.
function normalise(r) {
  const k = r.scale || 1, f = v => (v == null ? null : v / k);
  for (const s of r.spots) { s.sc = s.sc.map(f); s.peak = f(s.peak); if (s.yd != null) s.yd = f(s.yd); if (s.best) s.best.score = f(s.best.score); }
  for (const z of r.zones) z.sc = z.sc.map(f);
  // The day's cut points, and yesterday's, on the same 0 to 1 scale.
  const cv = c => (c ? Object.fromEntries(Object.entries(c).map(([w, v]) => [w, f(v)])) : null);
  if (r.cuts) r.cuts = Object.fromEntries(Object.entries(r.cuts).map(([d, c]) => [d, cv(c)]));
  if (r.yd_cut) r.yd_cut = cv(r.yd_cut);
  return r;
}

// ---------- sharing ----------
async function share(id) {
  const p = placeById(id), rs = rateById(id), s = hour == null ? null : rs?.sc[hour];
  const ex0 = rs && s != null ? explainAt(p, rs, hour) : { helps: [], hurts: [] };
  const ex = { helps: ex0.helps.map(plainAges), hurts: ex0.hurts.map(plainAges) };
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1350;
  const g = c.getContext('2d');
  await document.fonts.ready;
  g.fillStyle = '#000'; g.fillRect(0, 0, 1080, 1350);
  const grad = g.createRadialGradient(540, 520, 20, 540, 520, 520); grad.addColorStop(0, gradeNum(s ?? null, hour, s != null && partAt(rs)) >= 3 ? 'rgba(235,185,42,0.35)' : 'rgba(80,80,80,0.25)'); grad.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = grad; g.fillRect(0, 0, 1080, 1350);
  g.fillStyle = '#ebb92a'; g.font = '900 64px Archivo'; g.fillText('NVR', 72, 120);
  g.fillStyle = '#fff'; g.font = '800 30px Archivo'; g.fillText('HOT MAP', 230, 118);
  g.fillStyle = '#a3a3a3'; g.font = '500 34px "Hanken Grotesk"'; g.fillText(`${rules.name} · ${fmtDate(barAt())} ${fmtTime(barAt())}${ti > 0 ? ' (forecast)' : ''}`, 72, 200);
  g.fillStyle = '#fff'; g.font = '800 60px Archivo';
  const wrap = (text, x, y, w, lh) => { const words = text.split(' '); let line = ''; for (const wd of words) { if (g.measureText(line + wd).width > w && line) { g.fillText(line.trim(), x, y); y += lh; line = ''; } line += wd + ' '; } g.fillText(line.trim(), x, y); return y + lh; };
  let y = wrap(p.name.toUpperCase(), 72, 320, 936, 70);
  const pt = s != null && partAt(rs), w = wordOf(s, hour, pt);
  g.fillStyle = w ? '#ebb92a' : '#3a3a3a'; g.fillRect(72, y - 10, 420, 96);
  g.fillStyle = w ? '#000' : '#fff'; g.font = '900 52px Archivo'; g.fillText((w ? WORD_LABEL[w] : 'Not rated').toUpperCase(), 96, y + 58);
  if (w && pt) { g.fillStyle = '#d0d0d0'; g.font = '700 36px "Hanken Grotesk"'; g.fillText('PARTIAL: some data missing', 520, y + 52); }
  y += 160;
  g.font = '500 36px "Hanken Grotesk"';
  for (const t of ex.helps.slice(0, 4)) { g.fillStyle = '#ebb92a'; g.fillText('+', 72, y); g.fillStyle = '#fff'; y = wrap(t, 116, y, 890, 46) + 8; }
  for (const t of ex.hurts.slice(0, 2)) { g.fillStyle = '#ff6b5e'; g.fillText('−', 72, y); g.fillStyle = '#d0d0d0'; y = wrap(t, 116, y, 890, 46) + 8; }
  g.fillStyle = '#a3a3a3'; g.font = '500 28px "Hanken Grotesk"';
  g.fillText('NVR\'s rating: a model, not a measurement. Not for navigation.', 72, 1220);
  g.fillStyle = '#ebb92a'; g.font = '700 32px "Hanken Grotesk"'; g.fillText('nvrbaits.com', 72, 1275);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  // Another group's spot carries its part of the Bay, so the link opens that group.
  const url = `https://nvrbaits.com/#spot=${encodeURIComponent(id)}&species=${species}${GROUP.id !== firstGroup().id ? `&region=${encodeURIComponent(p.region)}` : ''}`;
  const file = new File([blob], `nvr-hot-map-${id}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: `${p.name}: NVR Hot Map`, text: url }); return; } catch { /* cancelled */ } }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove();
  try { await navigator.clipboard?.writeText(url); } catch { /* not allowed */ }
}

// ---------- banners: the warnings bar, late or old data ----------
// Over the map: the one warnings bar (below), small pills for a late or
// saved copy, and one dismissible note on striped bass.
function pill(kind, text, ...extra) { return h(`div.pill.${kind}`, h('span.tx', text), ...extra); }

// ---------- weather warnings: one bar, and a screen with all of them ----------
// Corey, 16 Dec 2026: "Give me the warning for ... the area on the map that
// the customer is looking at ... one warning at a time. If they click the
// warning, they should be able to open up a screen ... that goes through
// all the weather warnings for the day. I want one bar at the top of the
// screen."
//
// The bar is one line, never more, and never opens in place. It names the
// most serious warning in force for the part of the Bay the page shows
// ("Gale Warning · Upper Bay · until 6 pm") and how many other lines the
// warnings screen lists ("+1 more"); when none covers the water in view but
// some are in force elsewhere it says so, calmly ("No warning here · 2
// elsewhere on the Bay"), so it never hides that warnings exist. No bar at
// all when none is in force. It follows the map (moveend) and the
// five-minute check, which drops warnings that have ended (when.js
// alertsInForce: red team P2). The wording shortens to fit its one line:
// "+3", then without the part of the Bay, then the warning's name alone.
//
// Where the visitor is looking, as the page itself names it (16 Dec 2026):
// the part of the Bay of the place open on the page, else the part of the
// Bay the summary line names (inView: the chosen part, else the part most
// of the places in view are in), with that part's Weather Service marine
// zones (when.js regionView). A place open on the page adds its own zone,
// so the bar agrees with the warning flag beside its grade.
function warnHere() {
  if (!map?.getCenter || !places) return null;
  const id = ctx?.kind === 'spot' ? ctx.id : null;
  const p = id ? placeById(id) || indexOf(places.zones).get(id) : null;
  return regionView(MZ, p?.region || inView(), p && zoneOf(p.id) ? [zoneOf(p.id)] : []);
}
let warnHereNow = null, lastWarnHere = null;
function renderWarnBar() {
  const b = $('#banners'); if (!b || !report) return;
  const alerts = alertsInForce(report.alerts);
  let bar = $('#warn-bar');
  if (!alerts) { bar?.remove(); if (!$('#banners .pill.adv.unread')) b.prepend(pill('adv.unread', 'The Weather Service warnings could not be read at this update.', h('a.more', { href: nwsLink(report), target: '_blank', rel: 'noopener' }, 'Check'))); return; }
  $('#banners .pill.adv.unread')?.remove();
  const here = warnHere(); warnHereNow = here;
  if (!alerts.length) { bar?.remove(); if ($('#warn-screen') && !$('#warn-screen').hidden) renderWarnScreen(); return; }
  if (!bar) {
    bar = h('button', { type: 'button', id: 'warn-bar', class: 'warnbar', 'aria-haspopup': 'dialog', 'aria-controls': 'warn-screen' },
      h('span.dot', { 'aria-hidden': 'true' }), h('span.tx'), h('span.more'), h('span.chev', { 'aria-hidden': 'true' }, '\u203a'));
    // The bar opens the screen, and closes it when it is already open.
    bar.addEventListener('click', () => ($('#warn-screen').hidden ? openWarnScreen() : closeWarnScreen()));
    b.prepend(bar);
  }
  fitWarnBar(alerts, here);
  if ($('#warn-screen') && !$('#warn-screen').hidden) renderWarnScreen();
}
// The longest wording that fits the bar's one line, strictly: the text's
// own width (to the sub-pixel) within its box, so an ellipsis never shows
// (16 Dec 2026: a 1 px overflow passed and cut "until Tue 6 p…" at 390 px).
// Checked again when the map changes size (a phone turned on its side) and
// once the page's fonts have loaded.
function textFits(tx) {
  if (tx.scrollWidth > tx.clientWidth) return false;
  const r = document.createRange(); r.selectNodeContents(tx);
  const box = tx.getBoundingClientRect(), cs = getComputedStyle(tx);
  const inner = box.width - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
  return r.getBoundingClientRect().width <= inner + 0.01;
}
function fitWarnBar(alerts = alertsInForce(report?.alerts), here = warnHereNow) {
  const bar = $('#warn-bar'); if (!bar || !alerts?.length) return;
  const tx = bar.querySelector('.tx'), more = bar.querySelector('.more');
  let w = null;
  for (let fit = 0; fit <= 3; fit++) {
    w = warnBar(alerts, here, Date.now(), fit);
    tx.textContent = w.text; more.textContent = w.more; more.hidden = !w.more;
    if (textFits(tx)) break;
  }
  bar.className = `warnbar ${w.kind}`;
  const n = w.n, others = n ? ` ${n} other warning${n > 1 ? 's' : ''} on the list.` : '';
  const said = w.kind === 'warn' ? `Weather warning for the water in view: ${warnBar(alerts, here, Date.now(), 0).text}.${others}` : `No weather warning for the water in view.${n ? ` ${n} warning${n > 1 ? 's' : ''} in force elsewhere on the Bay.` : ''}`;
  bar.setAttribute('aria-label', `${said} Open the list of weather warnings today.`);
}
document.fonts?.ready?.then(() => fitWarnBar());

// The warnings screen: every warning in force, one line per kind and end
// time naming all its areas (when.js alertGroups and groupArea), the ones
// for the water in view first, each with the Weather Service's own words
// and link under Details. A sheet over the map on a phone, a panel on a
// wide screen; Close, Escape and Back close it, focus stays inside while
// it is open and goes back to the bar, and the map under it never moves.
function renderWarnScreen() {
  const el = $('#warn-screen'); if (!el) return;
  const list = $('#warn-list'), alerts = alertsInForce(report?.alerts) || [], here = warnHereNow;
  const mine = new Set(here ? warningsHere(alerts, here) : []);
  const groups = alertGroups(alerts), first = groups.filter(g => g.alerts.some(a => mine.has(a)));
  const order = [...first, ...groups.filter(g => !first.includes(g))];
  const open = new Set([...list.querySelectorAll('.wg[data-open]')].map(e => e.dataset.key));
  const where = here?.part ? partName(here.part) : null;
  // The count is the screen's own lines, the same count as the bar's "+N".
  $('#warn-sub').textContent = !alerts.length ? `No National Weather Service warning is in force for the ${GROUP.id === 'md' ? 'Maryland Bay or tidal Potomac' : GROUP.name} now.`
    : `${groups.length} warning${groups.length > 1 ? 's' : ''} in force from the National Weather Service${where ? `. ${first.length ? `First, ${first.length > 1 ? 'the ones' : 'the one'} for the water in view` : 'None for the water in view'} (${where})` : ''}.`;
  list.replaceChildren(...order.map(g => {
    const key = `${g.event}|${g.until || ''}`, isOpen = open.has(key), inView = first.includes(g);
    const heads = [...new Set(g.alerts.map(a => a.headline).filter(Boolean))];
    const det = h('div.wdet', { id: `wdet-${order.indexOf(g)}`, hidden: !isOpen },
      ...g.alerts.map(a => h('p.area', h('strong', 'Area: '), alertArea(a), '. ', link(a.link, 'Read it on weather.gov'))),
      ...heads.map(t => h('p.head', t)));
    const btn = h('button.wmore', { type: 'button', 'aria-expanded': String(isOpen), 'aria-controls': det.id }, isOpen ? 'Hide details' : 'Details');
    const li = h('li.wg', { 'data-key': key, ...(isOpen ? { 'data-open': '' } : {}), class: `wg${g.rank >= 30 ? ' w3' : g.rank >= 20 ? ' w2' : ''}${inView ? ' here' : ''}` },
      h('p.wt', h('strong', g.event), ' ', alertUntil(g)),
      h('p.wa', groupArea(g)),
      inView ? h('p.wh', 'Covers the water in view') : null,
      btn, det);
    btn.addEventListener('click', () => { const o = det.hidden; det.hidden = !o; btn.setAttribute('aria-expanded', String(o)); btn.textContent = o ? 'Hide details' : 'Details'; if (o) li.dataset.open = ''; else delete li.dataset.open; });
    return li;
  }));
}
let warnBack = null;
function openWarnScreen() {
  const el = $('#warn-screen'); if (!el || !el.hidden) return;
  warnBack = document.activeElement;
  warnHereNow = warnHere() || warnHereNow;
  renderWarnScreen();
  el.hidden = false; document.body.classList.add('warn-open');
  // Back (the phone's back gesture) closes it: one history entry, same address.
  try { history.pushState({ ...(history.state || {}), nvrWarn: 1 }, ''); } catch { /* not allowed */ }
  $('#warn-x').focus({ preventScroll: true });
}
function closeWarnScreen(fromHistory = false) {
  const el = $('#warn-screen'); if (!el || el.hidden) return;
  el.hidden = true; document.body.classList.remove('warn-open');
  if (!fromHistory && history.state?.nvrWarn) history.back();
  const back = warnBack?.isConnected ? warnBack : $('#warn-bar');
  back?.focus?.({ preventScroll: true });
}
$('#warn-x').addEventListener('click', () => closeWarnScreen());
// On a wide screen the panel leaves the map in view; it is a dialog all the
// same (focus stays inside it), so a press anywhere outside it, on the map
// or another control, closes it first, as Escape does (16 Dec 2026: the
// map stayed clickable under an open dialog). The bar itself toggles it.
document.addEventListener('pointerdown', e => {
  const el = $('#warn-screen');
  if (!el || el.hidden || el.contains(e.target) || e.target.closest?.('#warn-bar')) return;
  closeWarnScreen();
}, true);
$('#warn-screen').addEventListener('click', e => { if (e.target.id === 'warn-screen') closeWarnScreen(); });
$('#warn-screen').addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeWarnScreen(); return; }
  if (e.key !== 'Tab') return;
  const f = [...$('#warn-screen').querySelectorAll('button, a[href]')].filter(x => x.offsetParent !== null);
  const k = f.indexOf(document.activeElement);
  if (e.shiftKey && k <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && k === f.length - 1) { e.preventDefault(); f[0].focus(); }
});
addEventListener('popstate', () => { if (!$('#warn-screen').hidden) closeWarnScreen(true); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#warn-screen').hidden) { e.preventDefault(); closeWarnScreen(); } });
addEventListener('hashchange', () => closeWarnScreen(true));
// A group whose files could not be loaded: when (ms), so moving the map does
// not ask for it again at every stop (onMove waits 30 s), and its one note.
const failedGroup = new Map();
const justFailed = id => Date.now() - (failedGroup.get(id) ?? -Infinity) < 30000;
function renderBanners() {
  const b = $('#banners');
  for (const el of [...b.children]) if (el.id !== 'warn-bar' && !el.matches('.pill.adv.unread') && !(el.dataset.failedGroup && justFailed(el.dataset.failedGroup))) el.remove();
  renderWarnBar();
  // Parts of the page from different updates (plan 1b): say which part is
  // from which update. An overdue update is said on the update line below.
  const mixed = partsNote(); if (mixed) b.append(pill('info', mixed));
  if (stale) b.append(pill('info', `No signal: showing the copy saved on this device (${stale}).`));
  // Warnings from the update, because the hourly check could not read them.
  const from = alertsLabel(report); if (from) b.append(pill('info', from));
  const why = firstNote ? (firstNote.in_season ? `Striped bass are not rated today: the map follows ${agencyList(unknownParts(firstNote), true)} season rules, and today\'s are not entered yet.` : `Striped bass: ${NOT_YET.toLowerCase()}. ${notYetWhy(firstNote.name, index.day)}`) : null;
  const sn = $('#species-note'); sn.hidden = !why; sn.textContent = why || '';
  const n = $('#note'); n.replaceChildren();
  const key = `nvr-hot-note-${mdToday()}`;
  if (why && !store.get(key, false)) {
    const x = h('button.x', { type: 'button', 'aria-label': 'Dismiss' }, '×');
    x.addEventListener('click', () => { store.set(key, true); n.replaceChildren(); });
    n.append(pill('info', 'Striped bass not rated today', h('button', { type: 'button', 'data-open-species': '' }, 'Why'), x));
  }
  renderUpd();
}
// "Updated 7:45 pm, next update 4:30 am": in the header on a wide screen, on
// the time bar on a phone (plan 1e). An update that is well overdue is said
// on the same line, in gold, rather than in a banner of its own; so is a
// report from before updates had times (no next update named) once the
// schedule's next update after it is overdue (when.js updateLine).
function updText() {
  // With the hourly readings in: "Ratings updated 12:30 pm. Readings 2:30 pm." (live.js).
  const line = headerLine(report);
  if (!line) return { text: '', late: false };
  return { text: line, late: LATE.test(line) };
}
function renderUpd() {
  const u = updText();
  // In parts that each stay whole, so a narrow bar breaks the line between them.
  for (const el of [$('#upd'), $('#t-upd')]) { if (el.textContent !== u.text) el.replaceChildren(...u.text.split(/(?<=[,.]) | (?=not in yet$)/).flatMap((x, n) => [n ? ' ' : '', h('span.nw', x)])); el.classList.toggle('late', u.late); }
}
// The report, the ratings and the forecast each carry the update they came
// from. When they differ, say which is which rather than mix them silently.
function partsNote() {
  const rid = report?.run?.id;
  if (!rid) return null;
  const parts = [];
  if (R?.run?.id && R.run.id !== rid) parts.push(`the ratings are from the ${runName(R.run)} update`);
  const m = fc.meta();
  if (m?.run && m.run !== rid) parts.push(`the forecast is from the ${runName(m.run)} update`);
  else if (m && !m.run && report.run.at && Date.parse(m.made) < Date.parse(report.run.at)) parts.push(`the forecast was made ${fmtDay(m.made)} ${fmtTime(m.made)}, before this update`);
  return parts.length ? `The report is from the ${runName(rid)} update; ${parts.join(', and ')}.` : null;
}

// ---------- the bottom sheet (phone): closed, half or full ----------
const wide = () => matchMedia('(min-width: 768px)').matches;
let sheet = 'closed';
function sheetPx(state) {
  const H = $('#stage').clientHeight, safe = parseFloat(getComputedStyle($('#sheet-head')).paddingBottom) || 0;
  return state === 'full' ? Math.max(120, H - 8) : state === 'half' ? halfPx(H) : $('#sheet-head').offsetHeight + safe * 0;
}
// Half way, a spot opens tall enough to show its name, its word and the
// first reasons under "Working for it" (red team P28): as tall as that
// needs, at least 45% of the screen below the header and at most 60%, so
// some map stays above it. On a short screen the spot itself must stay in
// sight: the map keeps room for the keys at the top, the slim time bar
// (SLIM_BAR) and a strip of SPOT_STRIP px for the spot between them, and the
// card shows its name and word, with the first reasons when they fit; one
// drag or tap on the head shows the rest.
const SPOT_STRIP = 64, SLIM_BAR = 80;
function spotMapPx() {
  const wrap = $('#mapwrap').getBoundingClientRect(), tools = $('.tools').getBoundingClientRect();
  return Math.max(0, tools.bottom - wrap.top) + SLIM_BAR + SPOT_STRIP;
}
function halfPx(H) {
  const base = Math.round(H * 0.45);
  if (ctx?.kind !== 'spot' || wide()) return base;
  const p = $('#panel'), body = $('#sheet-body');
  const bottomOf = el => el.getBoundingClientRect().bottom - p.getBoundingClientRect().top + body.scrollTop + 12;
  const el = (H >= 560 && $('#ctx .helps li:nth-child(2)')) || $('#ctx .helps li') || $('#ctx .hurts li') || $('#ctx > p:not(.sub)') || $('#ctx .head');
  if (!el) return base;
  const head = $('#ctx .head') ? bottomOf($('#ctx .head')) : 0;
  return Math.round(Math.max(head, Math.min(H * 0.6, Math.max(base, bottomOf(el)), H - spotMapPx())));
}
// With a spot open on a phone, the spot sits in the part of the map that
// shows: below the keys at the top and above the time bar (red team P28).
// The map is moved by the difference only, so its own centre and padding
// are left as they were.
function spotInView() {
  if (wide() || !map || ctx?.kind !== 'spot' || sheet === 'full') return;
  if (map.isMoving()) { map.once('moveend', () => setTimeout(spotInView, 50)); return; }
  const p = placeById(ctx.id); if (!p) return;
  const wrap = $('#mapwrap').getBoundingClientRect(), tools = $('.tools').getBoundingClientRect(), tb = $('#timebar').getBoundingClientRect();
  const top = Math.max(0, tools.bottom - wrap.top) + 16, bottom = Math.min(wrap.height, tb.top - wrap.top) - 16;
  if (bottom - top < 24) return;
  const q = map.project([p.lon, p.lat]);
  if (q.y >= top && q.y <= bottom && q.x >= 24 && q.x <= wrap.width - 24) return;
  const dx = q.x - wrap.width / 2, dy = q.y - (top + bottom) / 2;
  if (QUALITY.on('camera')) camNudge(map, dx, dy); else map.panBy([dx, dy], { duration: 350 });
}
// Resizes the map only if its box changed since the map last took its size.
// A resize makes the map's canvas anew, draws it again and reports a move. A
// sheet move asked for it four times at the same size: the slide itself, the
// map's size watcher, the 280 ms timer and MapLibre's own watcher (which this
// cannot reach). The pixel density counts too: a window moved to a sharper
// screen keeps its size, and only a resize draws the map at the new density
// (review, 20 Dec 2026). A map wider than the browser's largest drawing
// surface (MapLibre's maxCanvasSize, a desktop on a 5K screen) has a smaller
// buffer than its size asks for, so it is resized each time, as before. On
// both tiers; nothing on screen changes (Stage 3, 20 Dec 2026).
function fitMap() {
  if (!map) return;
  const c = map.getContainer(), v = map.getCanvas(), w = c.clientWidth, h = c.clientHeight, r = map.getPixelRatio();
  if (v.style.width === `${w}px` && v.style.height === `${h}px` && v.width === Math.floor(w * r) && v.height === Math.floor(h * r)) return;
  map.resize();
}
function setSheet(state) {
  const sx = sfx.snapshot(); inSetSheet = true;
  const mb0 = mapBottom();
  sheet = state; if (state === 'half') halfAt = Date.now(); renderPeek(); foldJoinbar();
  const p = $('#panel'); p.dataset.state = state; p.style.height = '';
  $('#sheet-head').setAttribute('aria-expanded', String(state !== 'closed'));
  const st = $('#stage').style;
  if (wide()) { inSetSheet = false; st.removeProperty('--sheet-h'); st.removeProperty('--map-b'); return; }
  if (state === 'closed') fitClosed(false);
  else {
    st.setProperty('--sheet-h', `${sheetPx(state)}px`);
    // Full: the sheet covers the map, which stays at its half size behind it.
    st.setProperty('--map-b', `${sheetPx('half')}px`);
  }
  inSetSheet = false; sfx.play(sx);
  // A camera move started with the sheet waits for it (flyNear): the map's
  // size changes over these 280 ms, and a move started at once landed on the
  // old map's centre. Only when the map's own size changes.
  let done = null, w = null;
  if (mapBottom() !== mb0) { w = new Promise(r => { done = r; }); sheetWait = w; }
  // A camera move waiting for the sheet goes first; the spot is brought into
  // view after it (spotInView waits for a moving map), not before it.
  setTimeout(() => { fitMap(); placeLayers(); if (w) { if (sheetWait === w) sheetWait = null; done(); } if (state === 'half') setTimeout(spotInView, 0); }, 280);
  if (state !== 'full') fc.resume();
}
// Where the map's bottom edge is set (--map-b, or the sheet's height).
function mapBottom() { const st = $('#stage').style, mb = st.getPropertyValue('--map-b'); return /--sheet-h/.test(mb) ? st.getPropertyValue('--sheet-h') : mb; }
function renderPeek() {
  const pk = $('#peek'); if (!R || !report) return;
  const up = () => h('i.up', { 'aria-hidden': 'true' }, '▲'); // drawn by map.css (UI polish, stage 3)
  const open = sheet === 'closed' && !wide() ? h('span.sub', ' ', up()) : '';
  if (ctx?.kind === 'spot') {
    const p = placeById(ctx.id), s = rateById(ctx.id)?.sc[hour];
    pk.replaceChildren(p ? p.name : '', wordTag(s ?? null, hour, s != null && partAt(rateById(ctx.id))), flagEl(ctx.id), sheet === 'closed' && !wide() ? h('span.sub', ' · Why ', up()) : '');
  } else if (ctx?.kind === 'station') { const n = stationView(ctx.id, ctx.key)[0]?.textContent; pk.replaceChildren(n || 'Station', open); }
  else if (ctx?.kind === 'point') pk.replaceChildren('A point on the water', open);
  else pk.replaceChildren(...summary(), open);
  fitClosed();
  // The warnings bar names the same part of the Bay as the line above.
  const wh = JSON.stringify(warnHere());
  if (wh !== lastWarnHere) { lastWarnHere = wh; renderWarnBar(); }
}
// Closed, the sheet is as tall as its summary line needs: on a narrow phone
// the line takes two or three rows rather than cut off a time (red team P1).
let closedPx = 0;
function fitClosed(resize = true) {
  if (wide() || sheet !== 'closed') return;
  const px = $('#sheet-head').offsetHeight, st = $('#stage').style;
  if (!px) return;
  // Its own slide only for a change of its own (setSheet slides its own).
  const sx = px !== closedPx && !inSetSheet ? sfx.snapshot() : null;
  st.setProperty('--sheet-h', `calc(${px}px + env(safe-area-inset-bottom))`); st.setProperty('--map-b', 'var(--sheet-h)');
  sfx.play(sx);
  if (px !== closedPx) { closedPx = px; if (resize) setTimeout(() => { fitMap(); placeLayers(); }, 280); }
}
// The day in one line, for the part of the Bay in view: any advisory in the
// Weather Service's own name for it, the tide from NOAA's predictions and
// this phone's clock, and the latest measured wind and water temperature.
// It follows the time bar (red team P13): on the current hour, the latest
// measured wind and water with when they were measured; on an hour ahead,
// the forecast grid's values at the same station for that hour, labelled.
// The tide, for any hour, from NOAA's predictions.
function summary() {
  const rr = regionReport(inView()), out = [h('span.where', REGION[rr.id])];
  // A warning in force is the warnings bar at the top of the map, in the
  // Weather Service's words; it is not repeated down here.
  if (!report.alerts) out.push(h('span.adv', 'Advisories not read'));
  const t = tideState(rr);
  if (t) out.push(`${t.next.type === 'high' ? 'Rising' : 'Falling'} to ${fmtTime(t.next.at)}`);
  else out.push('No tide prediction for this hour');
  // Each part is kept whole (span.seg) and the line wraps between parts on
  // a phone, so a value and its time and age are never cut off (red team
  // P1). A value measured at its own time carries it beside it.
  if (ti === 0) {
    const w = firstOk(rr, 'wind'), wt = firstOk(rr, 'water_temperature');
    const same = w && wt && w.r.at === wt.r.at;
    if (w) out.push([`Wind ${RKIND.wind[1](w.r).replace(/, gusts.*/, '')}`, same ? '' : [' (', whenEl(w.r.at), ')']]);
    if (wt) out.push([`Water ${RKIND.water_temperature[1](wt.r)}`, same ? '' : [' (', whenEl(wt.r.at), ')']]);
    if (same) out.push(['measured ', whenEl(w.r.at)]);
  } else out.push(forecastBit(rr));
  const seg = x => (x instanceof Node && x.matches?.('.where, .adv, .fcx') ? x : h('span.seg', ...[x].flat(Infinity).filter(y => y !== '')));
  return out.map(seg).flatMap((x, n) => (n > 1 ? [' · ', x] : n === 1 ? [' ', x] : [x]));
}
// The forecast for the bar's hour at the region's first wind station.
function forecastBit(rr) {
  const el = h('span.fcx', h('span.tag', 'Forecast'), ' …'), t = barAt(), at = regionPoint(rr, 'wind');
  if (!at) { el.replaceChildren('No forecast point for this part of the Bay'); return el; }
  fc.valuesAt(at.lon, at.lat, t).then(v => {
    const bits = [v.wind.wspd != null ? `Wind ${compass(v.wind.wdir)} ${sp(v.wind.wspd)}` : `no wind forecast for ${fmtTime(t)}`, v.water.water != null ? `Water ${v.water.water.toFixed(1)}°F` : null].filter(Boolean);
    el.replaceChildren(h('span.tag', 'Forecast'), ` ${bits.join(' · ')}`);
  }).catch(() => el.replaceChildren('Forecast not loaded'));
  return el;
}
// Where a part of the Bay's forecast is read: the first station there that
// measures this kind (so the forecast is for the same place as the
// measurement it replaces), else its first station with a position.
function regionPoint(rr, kind) {
  const s = rr.stations.find(x => x.readings[kind]?.ok && posOf(x)) || rr.stations.find(x => x.readings[kind] && posOf(x)) || rr.stations.find(x => posOf(x));
  return s ? { ...posOf(s), name: s.name } : null;
}
const regionReport = id => report.regions.find(x => x.id === id) || report.regions[0];
const firstOk = (rr, k) => { for (const s of rr.stations) if (s.readings[k]?.ok) return { s, r: s.readings[k] }; return null; };
// The tide at the bar's hour (or now), from NOAA's predicted highs and lows:
// the ratings file's three days where it has the station, else the report's.
function tideState(rr, t = ti === 0 ? Date.now() : barAt()) {
  const td = rr.stations.find(s => s.tide?.ok);
  if (!td) return null;
  const ev = R?.tide?.[td.id]?.events || td.tide.events;
  const next = ev.find(e => Date.parse(e.at) > t);
  return next && ev.some(e => Date.parse(e.at) <= t) ? { td, next } : next && Date.parse(next.at) - t < 7 * HOUR ? { td, next } : null;
}

// ---------- the part of the Bay: chips, and which part is in view ----------
let lastView = null;
// The part of the Bay a group opens on when nothing in view says otherwise.
const homeRegion = () => GROUP.default_region || GROUP.regions[0].id;
function inView() {
  if (region !== 'all') return region;
  if (!map) return lastView || homeRegion();
  const b = map.getBounds(), n = {};
  for (const p of places.spots) if (b.contains([p.lon, p.lat])) n[p.region] = (n[p.region] || 0) + 1;
  return Object.entries(n).sort((x, y) => y[1] - x[1])[0]?.[0] || homeRegion();
}
function onMove() {
  // Without a shared position, ties in the lists go to the place nearest the
  // map's centre, so the lists follow the map.
  if (!here && !ctx && tab === 'spots' && R && places) { renderLists(); renderTable(); }
  // The centre moved into another group's places and out of this one's:
  // that group's dataset is shown.
  if (map && !switching) {
    const c = map.getCenter(), here = GROUP.map?.places_box;
    // A group that just could not be loaded is not asked for again for 30 s.
    if (!inBox(here, c.lng, c.lat)) { const g = allGroups().find(x => x.id !== GROUP.id && inBox(x.map?.places_box, c.lng, c.lat)); if (g && !justFailed(g.id)) { switchGroup(g.id, { region: 'all', fit: false }); return; } }
  }
  const v = inView(); if (v === lastView) return;
  lastView = v; renderPeek();
  if (!ctx && (tab === 'conditions' || tab === 'report')) renderTab();
}
// The part of the map that shows, in px from each edge of the map, as
// spotInView takes it: below the keys at the top, above the time bar, and
// left of the zoom buttons.
function mapClear(join = true) {
  const m = map.getContainer().getBoundingClientRect(), r = el => (el && el.offsetParent !== null ? el.getBoundingClientRect() : null);
  const top = Math.max(...['.tools', '.keys'].map(x => r($(x))?.bottom ?? m.top)) - m.top;
  const tb = r($('#timebar')), jb = r($('#joinbar')), ctl = r(document.querySelector('.maplibregl-ctrl-bottom-right'));
  // The join bar sits over the map above the time bar when it shows.
  const low = [tb?.height ? tb.top : null, join && jb?.height && jb.top > m.top + top ? jb.top : null].filter(v => v != null);
  return { top: Math.max(0, top), bottom: low.length ? Math.max(0, m.bottom - Math.min(...low)) : 0, left: 0, right: ctl?.width ? Math.max(0, m.right - ctl.left) : 0 };
}
// Maryland's chips fit as they always have (24 px round its spots). Another
// group's fit its spots into the part of the map that shows (mapClear), so
// none sits under the keys, the time bar or the zoom buttons.
let lastClear = null;
function fitPad(px) {
  if (GROUP?.id === 'md') return px;
  const W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
  // With the join bar showing too, a phone with the sheet half up and a
  // banner or two can have under 100 px of map left: then the spots may
  // sit behind the join bar rather than behind the sheet.
  let c = mapClear();
  if (H - c.top - c.bottom < 132) c = mapClear(false);
  lastClear = c;
  const pad = { top: c.top + 16, bottom: c.bottom + 16, left: c.left + 24, right: c.right + 16 };
  // Too little map left between them (a short screen, or a day with more
  // banners): narrow the margins evenly, so the spots still centre on the
  // part that shows rather than under the sheet.
  const fit = (a, b, room, min) => { const over = min - (room - a - b); if (over <= 0) return [a, b]; const k = Math.max(0, 1 - over / (a + b || 1)); return [a * k, b * k]; };
  [pad.top, pad.bottom] = fit(pad.top, pad.bottom, H, 100);
  [pad.left, pad.right] = fit(pad.left, pad.right, W, 120);
  return pad;
}
// Shows `center` at the map's zoom or `z`, whichever is closer in. On High
// the move is timed by its length and eased, and waits for the sheet
// (camera.js); on Standard it flies as it always has.
function flyNear(center, z) {
  if (!map) return;
  if (QUALITY.on('camera')) return camMove(map, { center, zoom: z0 => Math.max(z0, z) }, { wait: () => sheetWait });
  map.flyTo({ center, zoom: Math.max(map.getZoom(), z), speed: 1.6 });
}
function fitRegion(rg, animate = true) {
  if (!map) return;
  const fit = (b, o) => {
    // On High the move is timed and eased (camera.js), to exactly the view
    // fitBounds would show: fitBounds is this camera, flown to.
    const cam = animate && QUALITY.on('camera') ? map.cameraForBounds(b, o) : null;
    if (cam) return camMove(map, { center: cam.center, zoom: cam.zoom }, { wait: () => sheetWait });
    return map.fitBounds(b, { ...o, animate });
  };
  if (rg === 'all') return fit(groupView(), { padding: fitPad(10) });
  let a = [180, 90, -180, -90];
  for (const p of places.spots) if (p.region === rg) a = [Math.min(a[0], p.lon), Math.min(a[1], p.lat), Math.max(a[2], p.lon), Math.max(a[3], p.lat)];
  fit([[a[0], a[1]], [a[2], a[3]]], { padding: fitPad(24), maxZoom: 11 });
}
// The share of the chip row's width its fade covers (map.css).
const CHIP_FADE = 0.14;
// A chip for every part of the Bay listed, Maryland's first; "All" is
// every part of the group shown. A part of another group loads that group.
function renderChips() {
  const el = $('#region-chips');
  el.replaceChildren(...['all', ...allRegions().map(r => r.id)].map(r => h('button', { type: 'button', 'data-region': r, 'aria-pressed': String(region === r), 'aria-label': r === 'all' ? (allGroups().length > 1 ? `All of the ${GROUP.name}` : 'All of the Bay') : REGION[r] }, r === 'all' ? 'All' : SHORT[r])));
  chipsCue();
  // The chosen chip stays in view on a row that scrolls, clear of the fade
  // at its right edge (map.css: the last 14% of the row, unless the row is
  // scrolled to its end, where there is none).
  const on = el.querySelector('[aria-pressed="true"]');
  if (on && el.scrollWidth > el.clientWidth) {
    const a = on.offsetLeft - el.offsetLeft, b = a + on.offsetWidth, fade = el.clientWidth * CHIP_FADE + 8;
    if (a < el.scrollLeft) el.scrollLeft = Math.max(0, a - 8);
    else if (b > el.scrollLeft + el.clientWidth - fade) el.scrollLeft = Math.min(a - 8, b - el.clientWidth + fade);
    chipsCue();
  }
}
// A row wider than the screen fades at the edge that has more chips past it.
function chipsCue() {
  const el = $('#region-chips'), more = el.scrollWidth > el.clientWidth + 1;
  el.classList.toggle('scrolls', more);
  el.classList.toggle('at-end', more && el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
}
$('#region-chips').addEventListener('scroll', chipsCue, { passive: true });
addEventListener('resize', () => chipsCue());

// ---------- the panel: tabs, or something open in context ----------
function renderPanel() {
  if (!ctx || ctx.kind === 'join') fc.clearBand();
  syncPointMark();
  // The open spot is kept for next time; nothing open, nothing kept.
  if (viewTracked) saveView({ spot: ctx?.kind === 'spot' ? ctx.id : null });
  for (const b of document.querySelectorAll('.sheet-tabs [data-tab]')) { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', String(on && !ctx)); b.tabIndex = on ? 0 : -1; }
  for (const t of TABS) $(`#pane-${t}`).hidden = !!ctx || t !== tab;
  $('#ctx').hidden = !ctx;
  if (!ctx) $('#ctx').replaceChildren();
  // On a phone the part-of-the-Bay chips step aside while a spot or station
  // is open: they sort the lists, and the room goes to the reasons (P28).
  $('#panel').classList.toggle('has-ctx', !!ctx);
  foldJoinbar();
  renderChips();
  if (ctx) renderCtx(); else renderTab();
  renderPeek();
}
// A spot's card can grow just after the sheet opened half way (its wind
// flag comes with its hourly forecast, a moment later), which left only one
// reason in view at 390 x 664 (P28). Within a second and a half of opening,
// the half height is worked out again; later re-draws (the time bar, the
// five-minute check) never move the sheet under the reader's thumb.
let halfAt = 0;
function refitHalf() {
  if (wide() || sheet !== 'half' || ctx?.kind !== 'spot' || $('#panel').style.height || Date.now() - halfAt > 1500) return;
  const st = $('#stage').style, now = parseFloat(st.getPropertyValue('--sheet-h')) || 0, want = sheetPx('half');
  if (Math.abs(want - now) < 3) return;
  const sx = sfx.snapshot();
  st.setProperty('--sheet-h', `${want}px`); st.setProperty('--map-b', `${want}px`);
  sfx.play(sx);
  setTimeout(() => { fitMap(); placeLayers(); spotInView(); }, 280);
}
if ('ResizeObserver' in window) new ResizeObserver(() => refitHalf()).observe($('#ctx'));
function renderTab() {
  if (tab === 'spots') { renderPrompt(); renderLists(); renderTable(); }
  else if (tab === 'conditions') renderConditions();
  else if (tab === 'report') renderReport();
  else renderAbout();
}
function setTab(t) { tab = t; ctx = null; selected = null; store.set('nvr-hot-tab', t); renderPanel(); refreshMap(); $('#sheet-body').scrollTop = 0; }

// ---------- Conditions: one card per kind of reading ----------
const CARDS = [
  { id: 'tide', label: 'Tide', layer: 'tide' },
  { id: 'wind', label: 'Wind', layer: 'wind' },
  { id: 'water', label: 'Water temperature', layer: 'water_temperature' },
  { id: 'waves', label: 'Waves', layer: 'waves' },
  { id: 'salinity', label: 'Salinity', layer: 'salinity' },
  { id: 'river', label: 'River flow', layer: null },
  { id: 'sun', label: 'Sun and moon', layer: null },
  { id: 'forecast', label: 'Forecast', layer: 'fc-wind' },
];
const READ = { wind: 'wind', water: 'water_temperature', waves: 'waves', salinity: 'salinity' };
// The cards follow the time bar (red team P13): on the current hour each
// shows the latest measurement with its time and age; on an hour ahead, the
// forecast grid's value at the same station for that hour, labelled
// Forecast with its source, or that there is none. Never the earlier
// measurement for a later hour.
const FCARD = {
  wind: v => (v.wind.wspd != null ? { big: `${compass(v.wind.wdir)} ${sp(v.wind.wspd)}`, line: `${v.wind.gust != null ? `Gusts ${sp(v.wind.gust)} · ` : ''}${v.wind.src}` } : null),
  water: v => (v.water.water != null ? { big: `${v.water.water.toFixed(1)}°F`, line: v.water.src } : null),
  waves: v => (v.waves.wave != null ? { big: `${v.waves.wave.toFixed(1)} ft`, line: `${v.waves.per != null ? `period ${v.waves.per.toFixed(0)} s · ` : ''}${v.waves.src}` } : null),
  salinity: v => (v.water.salt != null ? { big: `${v.water.salt.toFixed(1)} PSU`, line: v.water.src } : null),
};
function cardData(id, rr) {
  const t = barAt(), at = `${fmtDay(t)} ${fmtTime(t)}`;
  if (id === 'tide') {
    const td = tideState(rr);
    return td ? { big: td.next.type === 'high' ? 'Rising' : 'Falling', line: `${ti ? `${at}: ` : ''}${td.next.type === 'high' ? 'High' : 'Low'} ${fmtTime(td.next.at)} at ${td.td.name} · NOAA prediction` } : { big: '—', line: `No NOAA tide prediction for ${ti ? at : 'now'} in this update`, nr: true };
  }
  if (READ[id]) {
    const k = READ[id];
    if (ti > 0) return { big: '…', line: `Forecast for ${at}`, fc: true };
    const f = firstOk(rr, k);
    if (f) return { big: RKIND[k][1](f.r).replace(/, gusts.*/, ''), line: [`${f.r.gust != null ? `Gusts ${f.r.gust.toFixed(1)} kn · ` : ''}${f.s.name}, `, whenEl(f.r.at)] };
    const any = rr.stations.some(s => s.readings[k]);
    // With the hourly light file, its own "not reporting since" time: the
    // update itself may have had the reading (live.js notReportingLine).
    return { big: '—', line: any ? (notReportingLine(rr.stations, k) || 'Not reporting at this update') : 'No station here measures this', nr: true };
  }
  if (id === 'forecast') return { big: '48 h', line: 'Wind, waves and currents, hour by hour, at each buoy' };
  if (id === 'river') {
    // A part with several rivers shows its first gauge reporting; the
    // detail lists every one.
    const all = riversOf(rr), v = all.find(x => x?.ok) || all[0], more = all.length > 1 ? ` · ${all.length - 1} more gauge${all.length > 2 ? 's' : ''}` : '';
    if (ti > 0) return { big: '—', line: `No river flow forecast for ${at}. Move the bar to Now for the latest reading.`, nr: true };
    if (v?.ok) return { big: `${v.value.toLocaleString('en-US')} cfs`, line: [`${v.name}, `, whenEl(v.at), v.provisional ? ' · provisional' : '', more] };
    return { big: '—', line: v ? `${v.text}${more}` : 'No USGS river gauge for this part of the Bay', nr: true };
  }
  const day = YMD_F.format(new Date(t)), sun = R.sun?.[rr.id]?.[day] || (ti === 0 ? rr.sun : null);
  return { big: sun ? `${fmtTime(sun.rise).replace(/ am/, '')}–${fmtTime(sun.set).replace(/ pm/, '')}` : '—', line: `${sun ? `Sunrise and sunset${ti ? `, ${fmtDay(t)}` : ''}, ${sun.at}` : 'Sun times missing'} · ${report.moon?.text || 'moon missing'}` };
}
function renderConditions(keepTable = false) {
  const rr = regionReport(inView()), t = barAt();
  $('#cond-where').textContent = `${rr.name}${region === 'all' ? ' (the part of the Bay in view)' : ''}, ${fmtDay(t)} ${fmtTime(t)}. ${ti === 0 ? 'Measured values are the station\'s own number with when it was measured.' : 'Forecast values are the forecast grid\'s own for that hour at the station; the tide is NOAA\'s prediction.'}`;
  $('#cards').replaceChildren(...CARDS.map(c => { const d = cardData(c.id, rr); const big = h(`span.bigv${d.nr ? '.nr' : ''}`, d.big), ln = h('span.ln', d.line);
    if (d.fc) {
      const k = READ[c.id], pt = regionPoint(rr, k);
      if (!pt) { big.textContent = '—'; ln.textContent = 'No forecast point for this part of the Bay'; }
      else fc.valuesAt(pt.lon, pt.lat, t).then(v => {
        const f = FCARD[c.id](v);
        if (f) { big.textContent = f.big; ln.replaceChildren(h('span.tag', 'Forecast'), ` ${fmtDay(t)} ${fmtTime(t)} at ${pt.name} · ${f.line}`); }
        else { big.textContent = '—'; big.classList.add('nr'); ln.textContent = `No forecast for ${fmtDay(t)} ${fmtTime(t)} at ${pt.name}: ${(c.id === 'wind' ? v.wind : c.id === 'waves' ? v.waves : v.water).why || 'not forecast here'}`; }
      }).catch(() => { big.textContent = '—'; ln.textContent = 'The forecast could not be loaded'; });
    }
    return h('button.ccard', { type: 'button', role: 'listitem', 'data-card': c.id, 'aria-pressed': String(cond === c.id) },
    h('span.lbl', c.label), big, ln); }));
  const box = $('#cond-detail');
  // The time bar moved: the Forecast card's buoy table follows it as it is.
  if (keepTable && cond === 'forecast' && box.querySelector('section.fc')) return;
  box.replaceChildren();
  if (!cond) return box.append(h('p.sub', 'Tap a card for its detail. Tide, wind, water temperature, waves and salinity also switch on that layer on the map.'));
  const c = CARDS.find(x => x.id === cond);
  box.append(h('h2', c.label));
  if (cond === 'forecast') {
    const hold = h('div', h('p.sub', 'Loading the forecast…'));
    box.append(hold);
    fc.conditionsDetail(rr.stations.filter(s => s.source === 'ndbc').map(s => s.id)).then(n => hold.replaceChildren(n));
  } else if (READ[cond]) {
    const k = READ[cond], sts = rr.stations.filter(s => s.readings[k]);
    // An hour ahead (red team P13): the forecast for that hour first; the
    // stations' latest measurements are shown only at Now, with their times.
    if (ti > 0) {
      const pt = regionPoint(rr, k), line = h('p', h('span.tag', 'Forecast'), ` ${fmtDay(t)} ${fmtTime(t)}…`);
      box.append(line);
      if (!pt) line.replaceChildren('No forecast point for this part of the Bay.');
      else fc.valuesAt(pt.lon, pt.lat, t).then(v => { const f = FCARD[cond](v); line.replaceChildren(h('span.tag', 'Forecast'), f ? ` ${fmtDay(t)} ${fmtTime(t)} at ${pt.name}: ${f.big} · ${f.line}` : ` No forecast for ${fmtDay(t)} ${fmtTime(t)} at ${pt.name}.`); }).catch(() => line.replaceChildren('The forecast could not be loaded.'));
    }
    if (cond === 'wind') box.append(...(rr.forecast.ok ? [...rr.forecast.periods.slice(0, 3).map(p => h('p', h('strong', `${p.name}: `), p.text)), h('p.sub', `National Weather Service marine forecast, zone ${rr.forecast.zone}, issued ${fmtDay(rr.forecast.updated)} ${fmtTime(rr.forecast.updated)}. `, link(rr.forecast.link, 'Latest forecast'))] : [h('p.nr', 'The marine forecast could not be read. '), link(rr.forecast.link, 'Read it at weather.gov')]));
    if (cond === 'water' && (rr.lines.week || rr.lines.month)) box.append(h('p', [rr.lines.week, rr.lines.month].filter(Boolean).join('; '), '.'));
    if (cond === 'water') { const wt = firstOk(rr, 'water_temperature'); const all = wt?.r.series; if (all?.length) { const ws = Date.parse(all[all.length - 1][0]) - 7 * 86400000; box.append(chart(all.filter(p => Date.parse(p[0]) >= ws), { unit: '°F', label: `Water temperature at ${wt.s.name}, last week` }), h('p.sub', `Hourly readings at ${wt.s.name}, last week. Tap the chart to read a value.`)); } }
    if (ti > 0) box.append(h('p.sub', 'The stations\' measurements are shown at Now, each with when it was measured. ', h('button.back', { type: 'button', 'data-goto': '0' }, 'Show now')));
    else box.append(h('h3', h('span.tag.m', 'Measured'), ' latest at each station'), ...(sts.length ? sts.map(s => stationLine(s, k, true)) : [h('p.nr', 'No station in this part of the Bay measures this.')]));
  } else if (cond === 'tide') {
    const td = rr.stations.find(s => s.tide?.ok);
    if (td?.tide.curve?.length) box.append(chart(td.tide.curve, { unit: ' ft', nowIso: new Date().toISOString(), label: `Predicted tide at ${td.name} today`, marks: td.tide.events.filter(e => e.at >= td.tide.curve[0][0] && e.at <= td.tide.curve[td.tide.curve.length - 1][0]).map(e => ({ at: e.at, v: e.ft, text: `${e.type === 'high' ? 'H' : 'L'} ${fmtTime(e.at)}`, top: e.type === 'high' })) }));
    box.append(...rr.stations.filter(s => s.tide).map(s => h('div.row', h('span.k', link(s.link, s.name)), h('span.v', s.tide.ok ? s.tide.events.map(e => `${e.type === 'high' ? 'High' : 'Low'} ${fmtTime(e.at)}`).join(' · ') : h('span.nr', 'no prediction')))),
      levelLine(td) ? h('p.sub', levelLine(td)) : null, h('p.sub', 'NOAA predictions, in feet above mean lower low water. Current predictions are on the map under Layers.'));
  } else if (cond === 'river') {
    const own = riversOf(rr);
    box.append(...(own.length ? own.map(v => h('p', v.ok ? link(v.link, v.text) : h('span.nr', v.text))) : [h('p.nr', 'No USGS river gauge for this part of the Bay in the report.')]),
      ...report.regions.filter(x => x.id !== rr.id).flatMap(x => riversOf(x).map(v => h('p.sub', `${x.name}: `, v.ok ? link(v.link, v.text) : v.text))));
  } else {
    const days = R.sun?.[rr.id] || {};
    box.append(h('p', rr.lines.sun, '.'), h('p', `Moon: ${report.moon?.text || 'missing'}.`),
      ...Object.entries(days).slice(1).map(([d, x]) => h('p.sub', `${fmtDay(x.rise)}: sunrise ${fmtTime(x.rise)}, sunset ${fmtTime(x.set)} (${x.at})`)),
      h('p.sub', 'Worked out from the date and position, not measured.'));
  }
  if (c.layer) box.append(h('p.sub', `Shown on the map: the ${LAYERS.find(l => l.id === c.layer).label.toLowerCase().replace(' (moving)', '')} layer is on. Turn it off under Layers.`));
}

// ---------- Report: the written Bay report, the part in view first ----------
function renderReport() {
  const v = inView(), pane = $('#pane-report');
  const regs = region !== 'all' ? [regionReport(region)] : [regionReport(v), ...report.regions.filter(r => r.id !== v)];
  const mixed = partsNote();
  pane.replaceChildren(...[h('p.sub', reportWhen(report)), mixed ? h('p.sub', mixed) : null].filter(Boolean),
    ...alertCards(report),
    ...[dnrReportCard(report)].filter(Boolean),
    ...regs.map((r, n) => h('details.rsec', { open: n === 0, 'data-region-sec': r.id }, h('summary', r.name, n === 0 && region === 'all' ? h('span.sub', ' · in view') : null), ...regionCards(r, report))),
    h('details.rsec', h('summary', 'Striped bass season'), h('div.card', ...seasonParts(report, seasonByDay(report, index)))),
    h('details.rsec', h('summary', 'Water quality'), h('div.card', ...waterParts(report))),
    h('p.warn', h('strong', report.footer)), h('p.sub', report.credits));
}

// ---------- About ----------
const NOTICE = $('#notice')?.textContent || '';
function renderAbout() {
  const al = $('#about-link'); if (al) al.href = `about.html${aboutQuery()}`;
  // Another group's water follows its own agencies' regulations.
  const n = $('#notice');
  if (n) n.textContent = GROUP.id === 'md' ? NOTICE : NOTICE.replace('Check Maryland\'s regulations', `Check ${agencyList(GROUP.regions.map(r => r.id))} regulations`);
  const ok = report.health.reduce((n, x) => n + x.ok, 0), bad = report.health.reduce((n, x) => n + x.failed, 0);
  $('#source-sum').textContent = `At the latest update ${ok} readings came in good and ${bad} did not, from ${report.health.length} sources. ${headerLine(report).replace(/\.$/, '')}.`;
}

// ---------- the sign-up: the NVR Baits waiting list ----------
// On nvrbaits.com the map sits inside the store's own page. There the sign-up
// is real: the email is handed to the store page, which sends it through
// Shopify's own customer form (tags: newsletter, Bay map, waiting list).
// Anywhere else (this preview address) it explains and saves nothing.
const STORE_ORIGINS = ['https://nvrbaits.com', 'https://www.nvrbaits.com'];
const CONSENT = 'By joining you agree to emails from NVR Baits about the launch and drops. Unsubscribe any time.';
// One offer wording everywhere: the join bar, the tour and landing cards, the
// Spots prompt, this panel and About (Corey, 15 Dec 2026, plan 4d). Its name
// is "The First 1,000" and the 15% is off the first drop (Corey, 18 Dec 2026).
const OFFER = 'one week early + 15% off the first drop';
const FIRST = 'The First 1,000';
// What a peanut bunker is and what the bait is for, in words only: never its
// size, colour or look, which stay under wraps until launch (plan 4a, 4c).
const BUNKER = 'A peanut bunker is a young Atlantic menhaden, the small baitfish the Bay\u2019s rockfish feed on. Our first bait, the Peanut Bunker Paddle Tail, is a soft plastic swimbait made to look and swim like one, for Chesapeake striped bass. Designed in Maryland.';
{ const ab = document.getElementById('about-bait'), ao = document.getElementById('about-offer'); if (ab) ab.textContent = BUNKER; if (ao) ao.textContent = `${FIRST}: ${OFFER}`; }
// Shopify's spam check (hCaptcha) guards the store's sign-up. Its notice is shown here, beside
// the form people actually use, in place of the badge Shopify would otherwise pin over the map.
const HCAP = () => h('p.sub.hcap', 'This site is protected by hCaptcha and its ',
  h('a', { href: 'https://www.hcaptcha.com/privacy', target: '_blank', rel: 'noopener' }, 'Privacy Policy'), ' and ',
  h('a', { href: 'https://www.hcaptcha.com/terms', target: '_blank', rel: 'noopener' }, 'Terms of Service'), ' apply.');
let joined = QS.get('joined') === '1' || store.get('nvr-hot-joined', false);
if (QS.get('joined') === '1') store.set('nvr-hot-joined', true);
let joinState = QS.get('joinerr') === '1' ? 'error' : null, ackTimer = null;
const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
function sendJoin(email) {
  joinState = 'sending'; document.body.dataset.join = 'sending'; renderCtx(); joinInView();
  for (const o of STORE_ORIGINS) { try { parent.postMessage({ type: 'nvr-join', email }, o); } catch { /* not framed by the store */ } }
  clearTimeout(ackTimer);
  ackTimer = setTimeout(() => { if (joinState === 'sending') { joinState = 'noreach'; document.body.dataset.join = 'noreach'; if (ctx?.kind === 'join') { renderCtx(); joinInView(); } } }, 4000);
}
addEventListener('message', e => {
  if (!STORE_ORIGINS.includes(e.origin) || e.data?.type !== 'nvr-join-ack') return;
  clearTimeout(ackTimer); joinState = 'sent'; document.body.dataset.join = 'sent'; if (ctx?.kind === 'join') { renderCtx(); joinInView(); }
});
function joinView() {
  // Value from the map first: it is free whether or not you join. Joining
  // is for the bait, and only what exists today is offered.
  // How many spots are open, when spots.json gives a number. When all 1,000
  // are taken the offer lines go and the sign-up stays (Corey, 18 Dec 2026).
  const full = spotsFull();
  const head = [h('h3', full ? 'Join the NVR Baits list' : `Join ${FIRST}`),
    h('p', 'The Hot Map is free, whether you join or not. The list is for our first bait.'),
    h('p', BUNKER),
    full ? h('p.spots.full', spotsLine(firstSpots))
      : h('div.offer', h('strong', `${FIRST}: ${OFFER}`), firstSpots ? h('p.spots', spotsLine(firstSpots)) : null, h('ul',
        h('li', `See it first: the design stays under wraps until launch, and ${FIRST} see it before anyone else.`),
        h('li', 'One week early: the launch drop opens to you a week before everyone else.'),
        h('li', '15% off the first drop.')),
        h('p.sub', 'For the first 1,000 people on the list. We email your code and early-access link before launch. One per person.'))];
  if (joined) return [...head, h('p.ok', { role: 'status' }, 'You\u2019re on the NVR Baits list.'), full ? null : h('p.sub', 'If you\u2019re one of the first 1,000, your code and early-access link come by email before launch.')];
  if (!EMBED) return [...head, h('p.sub', 'The sign-up works on nvrbaits.com. On this preview address it is switched off: nothing you type here is saved or sent.'),
    h('form.join', { onsubmit: 'return false' }, h('label', { for: 'join-email' }, 'Email'), h('input', { id: 'join-email', type: 'email', autocomplete: 'email', disabled: true }),
      h('p.sub', CONSENT), h('button', { type: 'submit', disabled: true }, 'Join'))];
  const email = h('input', { id: 'join-email', type: 'email', name: 'email', autocomplete: 'email', inputmode: 'email', required: true, placeholder: 'you@example.com' });
  if (ctx?.email) email.value = ctx.email;
  // A wrong email marks the field itself, not only the words under it (UI polish, 19 Dec 2026).
  if (joinState === 'bad') email.setAttribute('aria-invalid', 'true');
  email.addEventListener('input', () => email.removeAttribute('aria-invalid'));
  const msg = joinState === 'error' ? 'That did not go through. Check the email and try again.'
    : joinState === 'noreach' ? 'The sign-up could not reach the store. Try again, or join at nvrbaits.com.'
    : joinState === 'bad' ? 'That email does not look right. Check it and try again.'
    : joinState === 'sending' || joinState === 'sent' ? 'Joining…' : null;
  const btn = h('button.live', { type: 'submit' }, 'Join the list');
  if (joinState === 'sending' || joinState === 'sent') btn.disabled = true;
  const form = h('form.join', h('label', { for: 'join-email' }, 'Email'), email, h('p.sub', CONSENT), HCAP(), msg ? h('p', { role: 'status', class: joinState === 'sending' || joinState === 'sent' ? 'sub' : 'err' }, msg) : null, btn);
  form.addEventListener('submit', e => {
    e.preventDefault(); const v = email.value.trim();
    if (ctx) ctx.email = v;
    if (!emailOk(v)) { joinState = 'bad'; renderCtx(); $('#join-email')?.focus({ preventScroll: true }); joinInView(); return; }
    sendJoin(v);
  });
  return [...head, form];
}
// The panel opens at half height with the offer at its top, so the email box
// and the Join button (and any message between them) were below its edge.
// They are scrolled into view. On a small phone the half panel is shorter
// than the form, so it shows as much as fits, in this order: the whole form;
// the email box to the button; the email box and the message; the email
// box. The panel's height is unchanged (UI polish, decision 5).
function joinInView() {
  const body = $('#sheet-body'), f = $('#ctx form.join') || $('#ctx p.ok'); if (!body || !f) return;
  const b = body.getBoundingClientRect(), pad = 8, room = b.height - 2 * pad;
  const R = el => el?.getBoundingClientRect(), form = R(f), input = R(f.querySelector('input')) || form;
  const btn = R(f.querySelector('button')) || form, msg = R(f.querySelector('[role="status"]'));
  const spans = [[form.top, form.bottom], [input.top, btn.bottom], msg && [input.top, msg.bottom], [input.top, input.bottom]];
  const k = spans.findIndex(s => s && s[1] - s[0] <= room), [top, end] = spans[k] || spans[3];
  // The whole form: as little scroll as shows it. Less: the email box at the
  // top, so the "Email" label above it is not left half cut at the edge.
  let d = k === 0 ? Math.max(0, end - (b.bottom - pad)) : top - (b.top + pad);
  if (top - d < b.top + pad) d = top - (b.top + pad);
  if (d) body.scrollTop += d;
}
function openJoin(email) {
  if (joinState !== 'sending' && joinState !== 'sent') joinState = joinState === 'error' ? 'error' : null;
  openCtx({ kind: 'join', email: email || '' }); if (sheet === 'closed') setSheet('half');
  setTimeout(() => { if (!joined) $('#join-email')?.focus({ preventScroll: true }); joinInView(); }, 350);
  // The count again, in case the page has been open a while.
  loadSpots().then(s => { if (s?.open !== firstSpots?.open || !s !== !firstSpots) { firstSpots = s; showSpots(); } });
}
// ---------- The First 1,000: spots open ----------
// spots.json gives { open, updated }, or nothing (missing, more than 24 hours
// old or not in that shape): then the offer shows with no number, never a
// guess. When open is 0 the offer lines go everywhere and the sign-up stays.
let firstSpots = null;
const spotsFull = () => firstSpots?.open === 0;
function joinbarLabel() {
  const l = $('#joinbar label'); if (!l) return;
  // The name on the header row and, beside it (under it from 768 px), the
  // count and the offer. A wide screen has room for the whole offer
  // (.wide-only); a phone keeps it short. When full, no offer and no count.
  const n = firstSpots?.open, full = n === 0;
  // A narrow phone (under 380 px) says "1 week" to keep the row whole.
  const offer = [h('span.jb-one', 'One'), h('span.jb-1', '1'), ' week early + 15% off', h('span.wide-only', ' the first drop')];
  const sub = !firstSpots ? offer
    : full ? ['Join the list for the drop.']
    : [h('strong', n.toLocaleString('en-US')), ' left', h('span.wide-only', ' of 1,000'), ' \u00b7 ', ...offer];
  l.replaceChildren(h('span.jb-nm', h('i.jb-dot', { 'aria-hidden': 'true' }), h('b', full ? `${FIRST} is full.` : FIRST)), ' ', h('span.offer-tx', ...sub));
  $('#joinbar').classList.toggle('is-full', full);
  const b = $('#joinbar button'); if (b) b.textContent = full ? 'Join' : 'Claim spot';
  const c = $('#jb-chip');
  if (c) c.replaceChildren(h('i.jb-dot', { 'aria-hidden': 'true' }), h('b', full ? 'Join the list' : FIRST), n > 0 ? h('span.jb-n', `\u00b7 ${n.toLocaleString('en-US')} left`) : '', h('span.jb-up', { 'aria-hidden': 'true' }, '\u25b4'));
}
function showSpots() {
  const full = spotsFull();
  document.body.dataset.spots = !firstSpots ? 'none' : full ? 'full' : 'open';
  if (!joined) joinbarLabel();
  const chip = document.querySelector('.region-row .morning'); if (chip) chip.textContent = full ? 'Join the list' : `Join ${FIRST}`;
  if (EMBED) { const fl = $('#foot-link'); if (fl && fl.tagName === 'BUTTON') fl.textContent = full ? 'Join the list' : `Join ${FIRST}`; }
  const ao = $('#about-offer'); if (ao) ao.textContent = full ? spotsLine(firstSpots) : `${FIRST}: ${OFFER}`;
  if ($('#prompt')?.firstChild) renderPrompt();
  if (ctx?.kind === 'join') {
    // Keep what the visitor has typed, and where they were typing.
    const el = $('#join-email'), typing = el && document.activeElement === el;
    if (el && !el.disabled) ctx.email = el.value;
    renderCtx(); if (typing) $('#join-email')?.focus({ preventScroll: true });
  }
  if ($('#tour') && steps[tourAt]?.social) tourShow(tourAt);
}
const today = mdToday();
const days = store.get('nvr-hot-days', []);
if (!days.includes(today)) { days.push(today); store.set('nvr-hot-days', days.slice(-14)); }
// The join box at the bottom of the map opens the sign-up with the email typed.
$('#joinbar').addEventListener('submit', e => { e.preventDefault(); const v = $('#joinbar-email').value.trim(); $('#joinbar-email').value = ''; openJoin(v); });
function renderJoinbar() {
  const bar = $('#joinbar');
  if (joined) { bar.classList.remove('folded'); bar.classList.add('done'); bar.replaceChildren(h('span.done-tx', h('i.ok', { 'aria-hidden': 'true' }, '✓'), ' You’re on the NVR Baits list')); }
}
// ---------- The join bar folds (customer panel C4, T10; Corey, 19 Dec 2026) ----------
// On a phone the bar, the time bar and an open panel left a thin strip of
// map. So the bar folds to a small "The First 1,000" chip while a spot or
// the panel is open on a phone, and opens again by itself when they close.
// The visitor can also fold it with ▾ (kept folded on this phone for the
// rest of the day) and open it again with one tap on the chip. It never
// folds while the email box is in use, and it never goes away: the chip
// always stays on the map. Nothing leaves the phone.
const JB_FOLD = 'nvr-hot-jbfold';
let jbUser = store.get(JB_FOLD, null)?.day === today ? 'fold' : null; // 'fold', 'open' (chip tapped) or null
let jbWas = null;
// A short map (a phone on its side) also keeps it folded: the chip, not the bar (UI polish, decision 1).
const jbShort = () => !!$('#mapwrap')?.classList.contains('short');
const jbAuto = () => !wide() && (sheet !== 'closed' || !!ctx || jbShort());
const jbNow = () => `${wide()}|${sheet}|${ctx?.kind ?? ''}|${ctx?.id ?? ''}|${ctx?.key ?? ''}|${jbShort()}`;
// setSheet and renderPanel can run before these lines on load: until
// then there is nothing to fold (var, so the check is safe that early).
var jbReady = true;
// On a short map with the panel raised there is no room for the chip
// between the map's top buttons and the time bar: it steps aside, as the bar
// always did on a short map, until there is room again (UI polish, decision 1).
// Checked again whenever the top buttons move, as when a notice comes in (stage 3).
// Open there, the bar needs its own height and a gap above and below. Where
// the map is too short for that (a phone on its side with a warning and a
// notice, or with the keyboard up), it lies over the time bar until it is
// folded or sent (option B, owners 20 Dec 2026). And it never steps aside
// while its email box is in use: the keyboard shortens the map on some
// phones, and the box would vanish under the visitor's fingers.
function jbRoom() {
  const bar = $('#joinbar'), m = $('#mapwrap'); if (!bar || !m) return;
  const short = m.classList.contains('short'), typing = document.activeElement === $('#joinbar-email');
  // Measured where the top buttons rest: after a notice comes in they glide
  // down to their new place (motion.js), and are drawn higher until they stop.
  const dock = $('.top-dock'), tools = $('.top-dock .tools');
  const gap = short ? $('#timebar').getBoundingClientRect().top - (dock.getBoundingClientRect().top + dock.clientTop + tools.offsetTop + tools.offsetHeight) : Infinity;
  const was = bar.className;
  bar.classList.toggle('no-room', gap < 58 && !typing);
  bar.classList.toggle('over-tb', short && !bar.classList.contains('folded') && gap < bar.offsetHeight + 8);
  if (bar.className !== was) { placeTapCard(); placeLayers(); }
}
// The locate, + and - buttons are 44 px (UI polish, decision 6): 152 px with
// their gaps, standing on the time bar. Where that would reach under "Not for
// navigation" (a small phone with the panel half open) they are 34 px, as on
// a phone on its side, until there is room again (UI polish, stage 2).
function ctlRoom() {
  const m = $('#mapwrap'), note = $('.nav-note'), tb = $('#timebar'); if (!m || !note || !tb) return;
  const seen = note.getClientRects().length && tb.getClientRects().length;
  m.classList.toggle('ctl-tight', !!seen && !wide() && tb.getBoundingClientRect().top - note.getBoundingClientRect().bottom < 150 + 6);
}
function foldJoinbar() {
  const bar = $('#joinbar'), chip = $('#jb-chip'); if (!jbReady || !bar || !chip || joined) return;
  const auto = jbAuto(), now = jbNow();
  // A chip tap opens the bar for the panel or spot open then; the next
  // change (the sheet moved, another spot) lets it fold again.
  if (jbUser === 'open' && jbWas !== null && now !== jbWas) jbUser = null;
  jbWas = now;
  const typing = document.activeElement === $('#joinbar-email');
  const fold = !typing && (jbUser === 'fold' || (jbUser !== 'open' && auto));
  if (fold === bar.classList.contains('folded')) return;
  bar.classList.toggle('folded', fold);
  chip.hidden = !fold; chip.setAttribute('aria-expanded', String(!fold));
  jbRoom();
  // The bar's top edge moved: the tap card and the Layers list above it follow.
  placeTapCard(); placeLayers();
}
$('#jb-fold').addEventListener('click', () => { jbUser = 'fold'; store.set(JB_FOLD, { day: today }); foldJoinbar(); $('#jb-chip').focus({ preventScroll: true }); });
$('#jb-chip').addEventListener('click', () => { jbUser = 'open'; jbWas = jbNow(); store.set(JB_FOLD, null); foldJoinbar(); $('#joinbar-email').focus({ preventScroll: true }); });
$('#joinbar').addEventListener('focusout', () => setTimeout(() => { foldJoinbar(); jbRoom(); }, 0));
foldJoinbar();
function renderPrompt() {
  const box = $('#prompt'); box.replaceChildren();
  if (joined) return;
  const shown = store.get('nvr-hot-prompt', null);
  const due = shown ? shown.day === today && !shown.done : days.length > 1 || mine.size > 0;
  if (!due) return;
  if (!shown) store.set('nvr-hot-prompt', { day: today });
  const x = h('button.x', { type: 'button', 'aria-label': 'No thanks' }, '×');
  x.addEventListener('click', () => { store.set('nvr-hot-prompt', { day: today, done: true }); box.replaceChildren(); });
  const say = spotsFull() ? h('span', spotsLine(firstSpots)) : h('span', h('strong', `${FIRST}: `), `${OFFER}.`);
  box.append(h('div.prompt', say, h('button', { type: 'button', 'data-join': '' }, 'Join'), x));
}

(function sheetGestures() {
  const head = $('#sheet-head'), panel = $('#panel');
  let y0 = null, h0 = 0, moved = false;
  head.addEventListener('pointerdown', e => {
    if (wide()) return;
    y0 = e.clientY; moved = false;
    // Caught mid-slide (High): the drag starts from the height on screen,
    // and the slide stops there.
    if (sfx.state().running) {
      const v = $('#stage').getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
      sfx.finish(); panel.style.height = `${v}px`; h0 = v;
    } else h0 = panel.offsetHeight;
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener('pointermove', e => {
    if (y0 == null) return;
    const dy = y0 - e.clientY; if (Math.abs(dy) > 6) moved = true;
    if (moved) { panel.classList.add('dragging'); panel.style.height = `${Math.max(sheetPx('closed'), Math.min(sheetPx('full'), h0 + dy))}px`; }
  });
  const end = () => {
    if (y0 == null) return; y0 = null; panel.classList.remove('dragging');
    if (!moved) { setSheet(sheet === 'closed' ? 'half' : sheet === 'half' ? 'full' : 'closed'); renderPeek(); return; }
    const now = panel.offsetHeight, opts = ['closed', 'half', 'full'];
    setSheet(opts.reduce((a, b) => Math.abs(sheetPx(b) - now) < Math.abs(sheetPx(a) - now) ? b : a)); renderPeek();
  };
  head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
  head.addEventListener('keydown', e => { if (e.key === 'ArrowUp') { setSheet(sheet === 'closed' ? 'half' : 'full'); renderPeek(); } if (e.key === 'ArrowDown') { setSheet(sheet === 'full' ? 'half' : 'closed'); renderPeek(); } });
  // Rotation, browser bars and desktop/phone changes: keep the sheet's size right.
  const fit = () => { setSheet(sheet); fitMap(); };
  addEventListener('resize', fit); addEventListener('orientationchange', fit);
  // A short map (a short phone with the sheet raised) keeps only what is
  // needed to read it: the warnings, the Hot Map switch and Layers at the
  // top, and a slimmer time bar. The sign-up bar, keys and zoom buttons step
  // aside until there is room again (red team P16, P28).
  const short = () => { const m = $('#mapwrap'), was = m.classList.contains('short'); if (m.classList.toggle('short', !wide() && m.clientHeight < 340) !== was) foldJoinbar(); jbRoom(); ctlRoom(); };
  short();
  if ('ResizeObserver' in window) { new ResizeObserver(() => { short(); fitMap(); fitWarnBar(); placeTapCard(); }).observe($('#mapwrap')); new ResizeObserver(() => { placeTapCard(); ctlRoom(); jbRoom(); }).observe($('.top-dock')); }
})();
$('#time-info-btn').addEventListener('click', () => { const i = $('#time-info'); i.hidden = !i.hidden; $('#time-info-btn').setAttribute('aria-expanded', String(!i.hidden)); if (R) renderBar(); });

// Words like ebb, flood, drop-off, period and PSU open a short meaning on tap (red team P27).
initGlossary(h);

// ---------- start ----------
document.addEventListener('click', e => {
  const ft = e.target.closest('[data-fcfull],[data-fcbuoy-open],[data-fcshare],[data-fcfly]');
  if (ft) {
    if (ft.dataset.fcfull) { const [lat, lon] = ft.dataset.fcfull.split(',').map(Number); openFc({ kind: 'point', lat, lon }); }
    else if (ft.dataset.fcbuoyOpen) openFc({ kind: 'buoy', id: ft.dataset.fcbuoyOpen });
    else if (ft.dataset.fcshare) shareFc(ft.dataset.fcshare, ft);
    else { const t = parseFcLink(ft.dataset.fcfly), p = t?.kind === 'point' ? t : t && posOfId(t.id); if (p && map) { flyNear([p.lon, p.lat], 10); if (!wide()) setSheet('closed'); } }
    return;
  }
  if (e.target.closest('#fc-open')) { forecastButton(); return; }
  const mk = e.target.closest('[data-station],[data-pred]');
  if (mk) { openCtx({ kind: 'station', id: mk.dataset.station || null, key: mk.dataset.pred || null }); if (sheet === 'closed') setSheet('half'); return; }
  const t = e.target.closest('[data-spot],[data-back],[data-mine],[data-share],[data-fly],[data-species],[data-open-species],[data-close],[data-tab],[data-region],[data-card],[data-join],[data-showall],[data-sort],[data-goto],a.skip');
  if (!t) return;
  if (t.dataset.goto) return setTi(Number(t.dataset.goto));
  if (t.classList.contains('skip')) { e.preventDefault(); setTab('spots'); setSheet('full'); $('#list').open = true; $('#list summary').focus(); }
  else if (t.dataset.spot) { select(t.dataset.spot); setSheet('closed'); }
  else if (t.hasAttribute('data-back')) { ctx = null; selected = null; renderPanel(); refreshMap(); }
  else if (t.dataset.mine) { const add = !mine.has(t.dataset.mine); add ? mine.add(t.dataset.mine) : mine.delete(t.dataset.mine); store.set('nvr-hot-mine', [...mine]); renderCtx(); refreshMap(); renderPeek(); }
  else if (t.dataset.share) share(t.dataset.share);
  else if (t.dataset.fly) { select(t.dataset.fly, { fly: true }); setSheet('closed'); }
  else if (t.dataset.species) { $('#species-sheet').hidden = true; loadSpecies(t.dataset.species); }
  else if (t.hasAttribute('data-open-species')) { $('#species-sheet').hidden = false; $('#species-list button[aria-pressed="true"]')?.focus(); }
  else if (t.hasAttribute('data-close')) $('#species-sheet').hidden = true;
  else if (t.dataset.tab) { setTab(t.dataset.tab); if (t.hasAttribute('data-open') && sheet === 'closed') setSheet('half'); }
  else if (t.dataset.region) {
    const r = t.dataset.region;
    if (r !== 'all' && groupOf(r) && groupOf(r) !== GROUP.id) { switchGroup(groupOf(r), { region: r, fit: true }); return; }
    region = r; store.set('nvr-hot-region', region); ctx = null; selected = null; showAll = false; lastView = null; renderPanel(); refreshMap(); fitRegion(region);
  }
  else if (t.dataset.card) { cond = cond === t.dataset.card ? null : t.dataset.card; const l = CARDS.find(c => c.id === cond)?.layer; if (l) Promise.resolve(userLayer(l, true)).then(syncTicks); syncTicks(); renderConditions(); }
  else if (t.hasAttribute('data-join')) { store.set('nvr-hot-prompt', { day: today, done: true }); openJoin(''); }
  else if (t.hasAttribute('data-showall')) { showAll = true; renderTable(); }
  else if (t.dataset.sort) {
    sortBy = t.dataset.sort; store.set('nvr-hot-sort', sortBy);
    if (sortBy === 'near' && !here) askNear(); else { hereNote = sortBy === 'near' ? hereNote : ''; renderSort(); renderLists(); renderTable(); }
  }
});
document.querySelector('.sheet-tabs').addEventListener('keydown', e => {
  const n = TABS.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
  if (n !== TABS.indexOf(tab) && n >= 0 && n < TABS.length) { setTab(TABS[n]); $(`#tab-${TABS[n]}`).focus(); }
});
$('#species-btn').addEventListener('click', () => { $('#species-sheet').hidden = false; $('#species-list button[aria-pressed="true"]')?.focus(); });
$('#species-sheet').addEventListener('click', e => { if (e.target.id === 'species-sheet') e.target.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#species-sheet').hidden = true; });
// A drag can send more than one input event a frame, and each one drew the
// map, the lists and the bar again. The first of a frame is drawn at once,
// as before; any more in the same frame wait, and only the latest of them
// is drawn at the next frame (Stage 3, 20 Dec 2026).
let slideBusy = false, slideTo = null;
$('#slider').addEventListener('input', e => {
  if (playing) play();
  const v = Number(e.target.value);
  if (slideBusy) { slideTo = v; return; }
  slideBusy = true; setTi(v);
  requestAnimationFrame(() => { slideBusy = false; if (slideTo != null) { const w = slideTo; slideTo = null; setTi(w); } });
});
$('#t-prev').addEventListener('click', () => { if (playing) play(); setTi(ti - 1); });
$('#t-next').addEventListener('click', () => { if (playing) play(); setTi(ti + 1); });
$('#fc-play').addEventListener('click', play);
// The ticks under Layers always say what the map is drawing (red team P40):
// a forecast layer switched off by another one, or because it has nothing to
// show, is unticked too, and the Hot Map tick follows its switch.
function syncTicks() {
  const fw = fcWanted();
  for (const b of document.querySelectorAll('#layer-list input[data-layer]')) {
    const l = LAYERS.find(x => x.id === b.dataset.layer);
    // A choice still on its way on High shows as chosen.
    b.checked = l && (pend.has(l.id) || (l.fc && fw)) ? wantOn(l) : !!l?.on && (!l.fc || fc.active() === l.id);
  }
  const hb = $('#layer-list input[data-heat]'); if (hb) hb.checked = heatOn;
}
// The Layers panel (red team P21, P42). It hangs from the Layers button and
// is never taller than the map between there and the time bar; a long list
// scrolls inside it. Its place is fixed while it is open, so a note that
// appears higher up (a warning, the still-arrows note) never moves the row
// under a finger. On a phone with the sheet raised, too little map may be
// left for it: the sheet then drops to its one line, so every row can be
// reached.
const layersOpen = () => !$('#layers').hidden;
// The list ends above the sign-up (open or folded), or above the time bar
// when there is no sign-up on the map, so it covers neither (UI polish, decision 4).
const layersFloor = () => { const jb = $('#joinbar'), tb = $('#timebar').getBoundingClientRect().top; return jb && jb.offsetParent && !jb.hidden ? Math.min(jb.getBoundingClientRect().top, tb) : tb; }; // the bar may lie over the time bar (option B)
function placeLayers() {
  const el = $('#layers'); if (el.hidden) return;
  const dock = $('.top-dock').getBoundingClientRect(), btn = $('#layers-btn').getBoundingClientRect();
  const top = Math.round(btn.bottom - dock.top + 6);
  el.style.top = `${top}px`;
  // Too little room above the sign-up for a useful list (a phone on its
  // side): the list runs down to the time bar, over the sign-up, as before.
  const start = dock.top + top, jb = layersFloor(), floor = jb - 8 - start >= 120 ? jb : $('#timebar').getBoundingClientRect().top;
  el.style.maxHeight = `${Math.max(120, Math.floor(floor - 8 - start))}px`;
  moreCue();
}
// A fade and "More" at the bottom edge while rows are hidden below it.
function moreCue() { const el = $('#layers'); el.classList.toggle('more', !el.hidden && el.scrollHeight - el.scrollTop - el.clientHeight > 6); }
$('#layers').addEventListener('scroll', moreCue, { passive: true });
let sheetBeforeLayers = null;
function showLayers(on) {
  const el = $('#layers');
  if (on && !wide() && sheet !== 'closed') {
    const btn = $('#layers-btn').getBoundingClientRect();
    if (layersFloor() - btn.bottom - 14 < 260) { sheetBeforeLayers = sheet; setSheet('closed'); }
  }
  // Closing Layers puts the sheet back as it was.
  if (!on && sheetBeforeLayers) { if (sheet === 'closed') setSheet(sheetBeforeLayers); sheetBeforeLayers = null; }
  el.hidden = !on; $('#layers-btn').setAttribute('aria-expanded', String(on));
  document.body.classList.toggle('layers-open', on);
  if (on) { syncTicks(); placeLayers(); }
}
$('#layers-btn').addEventListener('click', () => showLayers(!layersOpen()));
addEventListener('resize', placeLayers);
addEventListener('resize', () => placeTapCard());
// The time bar's height (it is slimmer on a short map) is kept in --tb for what sits above it.
new ResizeObserver(() => { document.body.style.setProperty('--tb', `${$('#timebar').offsetHeight + 8}px`); placeLayers(); renderTicks(); placeTapCard(); ctlRoom(); }).observe($('#timebar'));
// A tap anywhere outside the open panel closes it, and does nothing else:
// it does not also open a spot or the forecast for that point.
let layersClosedAt = 0;
document.addEventListener('pointerdown', e => {
  if (!layersOpen() || e.target.closest('#layers, #layers-btn')) return;
  showLayers(false); layersClosedAt = Date.now();
}, true);
addEventListener('keydown', e => { if (e.key === 'Escape' && layersOpen()) showLayers(false); });

const isBuoy = id => report?.regions.some(g => g.stations.some(s => s.id === id && s.source === 'ndbc'));
const fc = createForecast({ h, $, fmtTime, fmtDay, link, store, getMap: () => map,
  // Stage 4: the tier's switches, and a step down asked for by the forecast
  // layer when its High streaks draw too slowly (never when the tier is pinned
  // in the address: then the layer steps down within Standard's own way).
  fx: n => QUALITY.on(n), stepDown: why => { if (QUALITY.tier !== 'high' || QUALITY.info().source === 'address') return false; QUALITY.stepDown(why); return true; },
  // The group shown's forecast folder (Maryland's fc/).
  base: () => (GROUP?.files.forecast ? gfile('forecast') : 'fc'), when: t => measured(t), whenEl,
  // A buoy's latest single reading from the hourly light file, when the
  // page has one for this update (its 24-hour graphs stay the forecast's).
  liveReading: (id, kind) => (report?.live ? report.regions.flatMap(g => g.stations).find(s => s.id === id && s.readings?.[kind]?.live)?.readings[kind] || null : null),
  timeline: () => TL,
  // A tap on a column of the forecast table moves the time bar to its hour.
  pickTime: ms => { const i = TL.indexOf(ms); if (i < 0) return false; if (playing) play(); setTi(i); return true; }, barChanged: () => { seafloor.forecast(); if (playing && !fc.active()) play(); if (R) renderBar(); }, colourChanged: () => seafloor.forecast(), panelFull: () => sheet === 'full' && !wide(),
  // Where the Hot Map's gold dots are on screen, so the forecast's numbers keep off them.
  dotPoints: () => (heatOn && map?.getLayer?.('spot-fc') && map.getZoom() < 10.5 ? map.queryRenderedFeatures({ layers: ['spot-fc'] }).map(f => map.project(f.geometry.coordinates)) : []),
  // Where the landmark, city and town names are on screen, so the numbers
  // never cover them (red team P16, P18): a name wins over a number. So does
  // a station's label: a number never covers its time and age.
  labelBoxes: () => [...labelBoxes(), ...markBoxes()],
  // The ring of a tapped point, so no number covers it.
  ringPoint: () => (tapAt && map ? map.project(tapAt) : null) });
// The screen boxes of the names drawn on the map, from each name's place,
// length and size. MapLibre does not say where it put a label, so the box is
// a little generous: a landmark may sit on either side of its point.
function labelBoxes() {
  if (!map?.getLayer) return [];
  // Every name layer drawn: landmarks, cities, towns and small places, and
  // the waters, rivers and islands (a wave number sat on "Herring Bay").
  const ids = ['names-landmark', ...ALLG(NAME_TIERS.map(t => `names-${t[0]}`))].filter(id => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
  if (!ids.length) return [];
  const z = map.getZoom(), seen = new Set(), out = [], SIZE = Object.fromEntries(allGroups().flatMap(g => NAME_TIERS.map(t => [`names-${t[0]}${SUF(g)}`, t[2]])));
  for (const f of map.queryRenderedFeatures({ layers: ids })) {
    const name = String(f.properties.name || ''), key = `${f.layer.id}/${name}`;
    if (!name || seen.has(key)) continue; seen.add(key);
    const p = map.project(f.geometry.coordinates), lm = f.layer.id === 'names-landmark';
    const size = lm ? (z <= 8 ? 11 : z >= 12 ? 13 : 11 + (z - 8) / 2) : SIZE[f.layer.id] || 12;
    // Names longer than 8 ems wrap onto more lines (text-max-width 8).
    const full = name.length * size * 0.62, lines = lm ? 1 : Math.max(1, Math.ceil(full / (8 * size)));
    const w = Math.min(full, lm ? 999 : 8 * size) + 4, hh = lines * size * 0.6 + size * 0.2 + 3;
    if (lm) out.push({ x0: p.x - w - size * 0.7, x1: p.x + w + size * 0.7, y0: p.y - hh - size, y1: p.y + hh + size });
    else out.push({ x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - hh, y1: p.y + hh });
  }
  return out;
}
// The background: satellite (the default), the USGS topo map, or our own
// dark background drawn from NOAA's charted water and depths. It is called
// "Dark", not "Chart": it is not a nautical chart (no soundings, buoys or
// channels; red team P22). Its saved key stays 'chart' so a choice already
// kept on a phone still works. Saved on this phone. If USGS does not answer,
// the dark background is shown.
const BASE_KEY = 'nvr-hot-base', BASES = [['sat', 'Satellite'], ['topo', 'Map'], ['chart', 'Dark']];
let base = ['sat', 'topo', 'chart'].includes(store.get(BASE_KEY)) ? store.get(BASE_KEY) : 'sat', baseFailed = false;
function applyBase(b) {
  base = b; if (!map?.getLayer) return;
  const vis = (ids, on) => { for (const id of ALLG(ids)) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  imagery.applyBase(b); depthShade.applyBase(b); shore.applyBase(b); seafloor.applyBase(b); vis(['base-topo'], b === 'topo'); vis(['base-fill'], b !== 'topo');
  vis(['land4', 'land5'], b === 'chart');
  // Over the satellite, NOAA's coarse chart (band 4) is left out: it runs over
  // land that only the fine chart's land covers. The navy fill covers that water.
  vis(['deep4'], b === 'chart');
  vis(['deep5', 'contour', 'shore4', 'shore5'], b !== 'topo');
  vis(NAME_TIERS.map(t => `names-${t[0]}`), b !== 'topo');
  for (const id of ALLG(['shore4', 'shore5'])) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', b === 'sat' ? 0.35 : 0.6);
  for (const el of document.querySelectorAll('[data-base]')) el.checked = el.value === b;
}
// On High the background crossfades once the new one's tiles are in, at most
// 0.8 s after the choice (xfade.js, Stage 3); otherwise it changes at once.
function setBase(b) {
  store.set(BASE_KEY, b);
  if (b === base || !QUALITY.on('basefade')) return applyBase(b);
  xf.crossfade(() => applyBase(b), { kind: 'base', ready: () => tilesLoaded(map), hold: 800 });
}

// The Hot Map: the gold heat, the zones' glow and the spot dots. One switch
// (#heat-btn) turns them on or off together, whatever forecast layer is on
// (plan 3a); the choice is kept on this device. The selection ring
// (spot-sel) is not one of them: an open spot stays marked.
const HEAT_LAYERS = ['zone-glow', 'zone-fill', 'zone-line', 'heat', 'spot', 'spot-fc'];
const hot = createHotGl({ getMap: () => map, fx: n => QUALITY.on(n), reducedNow: () => matchMedia('(prefers-reduced-motion: reduce)').matches });
// A step down to Standard mid-visit: the forecast and heat layers draw the
// Standard way from their next frame (Stage 4).
QUALITY.onChange(() => { fc.tierChanged(); hot.tierChanged(); });
// And the forecast numbers' fades end, or start (Stage 4, flag marks).
QUALITY.onChange(() => fc.marksChanged());
function applyHeatButton() {
  const b = $('#heat-btn');
  b.setAttribute('aria-checked', String(heatOn));
  b.title = heatOn ? 'Turn the gold heat and spot dots off' : 'Show the gold heat and spot dots';
}
function applyHeat() {
  applyHeatButton();
  document.body.classList.toggle('heat-off', !heatOn);
  hot.setVisible(heatOn); seafloor.forecast();
  if (!map?.getLayer) return;
  for (const id of HEAT_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', heatOn ? 'visible' : 'none');
  fc.moved();
}
$('#heat-btn').addEventListener('click', () => {
  heatOn = !heatOn; saveView({ heat: heatOn });
  // On High the heat and dots fade (xfade.js); the button changes at once.
  if (QUALITY.on('xfade')) { const on = heatOn; applyHeatButton(); xf.crossfade(() => { if (heatOn === on) applyHeat(); }, { kind: 'layer', ms: on ? XFADE.ms : XFADE.off }); } else applyHeat();
  syncTicks();
});

// The map library (about 270 KB compressed) loads alongside the data and
// never holds up the lists: Top spots, the table and the report show first.
const loadScript = src => new Promise((ok, fail) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = fail; document.head.append(el); });
const pmLib = loadScript('vendor/pmtiles.js');
const mapLib = Promise.all([loadScript('vendor/maplibre-gl.js'), pmLib]);


// A short first-visit tour: three cards, Skip on every one, shown once per
// device (seen or skipped) and replayed from About (Corey, 15 Dec 2026,
// red team P4). "Show me the map" on the first card closes it at once; the
// waiting-list ask stays on that first card (owners, 14 Dec 2026).
const TOUR_KEY = 'nvr-hot-tour', TOUR_EDITION = 6;
const TOUR = [
  { at: ['#joinbar'], title: 'Built for this water.', ask: true,
    text: 'We\u2019re NVR Baits, out of Maryland. We made the Hot Map for the people who fish the Bay, and it\u2019s yours, free. If it earns a place in your mornings, we hope our baits earn a place in your tackle box.',
    more: 'Our first drop is coming. The first 1,000 on the list get in a week early.' },
  { at: ['#heat-btn', '#mapwrap'], title: 'Gold is where it lines up',
    text: () => `Gold glow and dots are where conditions and structure line up best for your fish at the hour shown; brighter is better.${wavesOn() ? ' The blue wash is the wave forecast: paler means higher waves.' : ''} The Hot Map switch, top left, turns the gold off and on. Tap a dot to see why, or the water for its forecast.` },
  // The forecast table (brief, 19 Dec 2026): one card, edition 6.
  { at: ['#fc-open', '#mapwrap'], title: 'Hour by hour',
    text: 'Tap the water for the hour-by-hour forecast.' },
  { at: ['#timebar', '#slider'], title: 'The time bar and the Report', last: true,
    text: 'The bar at the bottom sets the hour for everything: Now is the latest measured, later hours are forecasts. Report, top right, is the written Bay report.' },
];
// Visitors from a social link get one landing card instead of the tour
// (plan 4f), once per device. Words only: nothing about how the bait looks.
const SOCIAL_KEY = 'nvr-hot-social';
const SOCIAL = { at: ['#mapwrap'], title: 'The bait isn\u2019t out yet.', social: true,
  text: 'While we finish our first bait, we built this free map of the Bay for the people who fish it.',
  more: () => spotsFull() ? 'Join the list to see the bait first.' : `Join the list to see the bait first. ${FIRST}: ${OFFER}.` };
let tourAt = -1, tourBack = null, steps = TOUR;
function wavesOn() { return document.body.classList.contains('fc-on') && !!document.querySelector('#layer-list input[data-layer="fc-waves"]:checked'); }
const visible = el => { if (!el || el.hidden) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
// On a short map (a phone on its side) the sign-up is only its chip and the
// card is taller than the room beside it: the card points at nothing there,
// as when the sign-up was hidden on a short map (UI polish, decision 1).
const tourSkips = el => el.id === 'joinbar' && $('#mapwrap').classList.contains('short');
function tourTarget(step) { for (const s of step.at) { const el = $(s); if (visible(el) && !tourSkips(el)) return el; } return null; }
function tourShow(i) {
  tourAt = i;
  let box = $('#tour');
  if (!box) {
    box = h('div', { id: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-title' });
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); tourEnd(); }
      if (e.key === 'Tab') { const b = [...box.querySelectorAll('button')]; const k = b.indexOf(document.activeElement);
        if (e.shiftKey && k <= 0) { e.preventDefault(); b[b.length - 1].focus(); } else if (!e.shiftKey && k === b.length - 1) { e.preventDefault(); b[0].focus(); } }
    });
    document.body.append(h('div', { id: 'tour-ring', 'aria-hidden': 'true' }), box);
  }
  const step = steps[i], ring = $('#tour-ring'), el = tourTarget(step);
  if (el && el.id !== 'mapwrap') { const r = el.getBoundingClientRect(); Object.assign(ring.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px' }); ring.hidden = false; }
  else ring.hidden = true;
  // Skip on every card (top right); the card's own buttons below it.
  const skip = h('button.tskip', { type: 'button', 'data-tour-end': '' }, 'Skip');
  const next = step.ask
    ? [h('button', { type: 'button', 'data-tour-join': '' }, 'Join the list'), h('button', { type: 'button', 'data-tour-next': '' }, 'How it works'), h('button.gold', { type: 'button', 'data-tour-end': '' }, 'Show me the map')]
    : step.social
    ? [h('button', { type: 'button', 'data-tour-join': '' }, 'Join the list'), h('button.gold', { type: 'button', 'data-tour-end': '' }, 'Show me the map')]
    : step.last
    ? [h('button.gold', { type: 'button', 'data-tour-end': '' }, 'Done')]
    : [h('button.gold', { type: 'button', 'data-tour-next': '' }, 'Next')];
  box.replaceChildren(h('div.thd', h('p.count', steps.length > 1 ? `${i + 1} of ${steps.length}` : 'Welcome'), skip), h('h3', { id: 'tour-title' }, step.title), h('p', typeof step.text === 'function' ? step.text() : step.text), ...(step.more ? [h('p', typeof step.more === 'function' ? step.more() : step.more)] : []), ...(step.sign ? [h('p.sign', step.sign)] : []), h('div.row', ...next));
  // Keep the card clear of the thing it points at.
  const r = el && el.id !== 'mapwrap' ? el.getBoundingClientRect() : null;
  box.classList.toggle('top', !!r && r.top + r.height / 2 > innerHeight / 2);
  box.querySelector('button.gold').focus({ preventScroll: true });
}
// Counted as seen as soon as it shows: a visitor who leaves mid-tour is not
// shown it again.
function tourStart(list = TOUR) { if (!$('#tour')) tourBack = document.activeElement; steps = list.filter(t => !t.when || t.when()); store.set(TOUR_KEY, TOUR_EDITION); tourShow(0); }
function tourEnd(join) {
  store.set(TOUR_KEY, TOUR_EDITION); tourAt = -1;
  $('#tour')?.remove(); $('#tour-ring')?.remove();
  if (join) openJoin(''); else tourBack?.focus?.({ preventScroll: true });
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-tour],[data-tour-next],[data-tour-end],[data-tour-join]');
  if (!t) return;
  if (t.hasAttribute('data-tour')) tourStart();
  else if (t.hasAttribute('data-tour-next')) tourShow(tourAt + 1);
  else tourEnd(t.hasAttribute('data-tour-join'));
});
addEventListener('resize', () => { if (tourAt >= 0) tourShow(tourAt); });
// For the tests: the ratings' index of the hour on the time bar (null when
// the hour has no rating).
window.nvrHour = () => hour;
// For the tests: which map layers are showing.
window.nvrLayerVis = id => map?.getLayer(id) ? map.getLayoutProperty(id, 'visibility') ?? 'visible' : null;
// For the tests: whether a buoy marker is within a finger's width (26 px) of a screen point.
window.nvrBuoyNear = (x, y) => {
  if (!map?.getLayer('buoy')) return false;
  const r = map.getContainer().getBoundingClientRect(), px = x - r.x, py = y - r.y;
  return map.queryRenderedFeatures([[px - 26, py - 26], [px + 26, py + 26]], { layers: ['buoy'] }).length > 0;
};
// For the tests: the map's zoom and centre.
// For the tests: where on screen a gold top-spot dot is, to tap it like a finger.
// Only a dot a finger can reach: none under a control (the sign-up bar, the
// time bar), and none beside a buoy marker, where the nearer of the two
// opens, so a tap may open the buoy's table instead (Gooses Reef).
window.nvrDotPoint = () => {
  if (!map?.getLayer('spot-fc')) return null;
  const r = map.getContainer().getBoundingClientRect();
  for (const f of map.queryRenderedFeatures({ layers: ['spot-fc'] })) {
    const q = map.project(f.geometry.coordinates), x = r.x + q.x, y = r.y + q.y;
    if (document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas') && !window.nvrBuoyNear(x, y)) return { x, y, id: f.properties.id };
  }
  return null;
};
window.nvrHot = () => hot.stats();
// For the tests: where a [lon, lat] point is on screen (page coordinates), to tap it like a finger.
window.nvrScreen = (lon, lat) => { if (!map) return null; const q = map.project([lon, lat]), r = map.getContainer().getBoundingClientRect(); return { x: r.x + q.x, y: r.y + q.y }; };
// For the tests: how many places are rated at the bar's hour, and how many of them partially.
// For the tests: the best word (5 Prime to 1 Poor) of the full-data and the
// partial places of a part of the Bay at the hour shown, as the dots show them.
window.nvrBestIn = rg => {
  if (!R || hour == null) return null;
  const out = { full: 0, partial: 0 };
  for (const s of R.spots) { if (s.sc[hour] == null || placeById(s.id)?.region !== rg) continue; const k = partAt(s) ? 'partial' : 'full'; out[k] = Math.max(out[k], gradeNum(s.sc[hour], hour, partAt(s))); }
  return out;
};
window.nvrRated = () => (R && hour != null ? { rated: R.spots.filter(s => s.sc[hour] != null).length, partial: R.spots.filter(s => s.sc[hour] != null && partAt(s)).length } : null);
// For the tests: the gold heat alone on or off (the dots stay, and so does
// the seafloor's level: only the heat changes), and the map's layer order.
window.nvrHeatOnly = on => hot.setVisible(on);
window.nvrLabelBoxes = () => labelBoxes();
// For the tests: where the open spot is on screen (page coordinates).
window.nvrSpotScreen = () => { const p = ctx?.kind === 'spot' && placeById(ctx.id); if (!p || !map) return null; const q = map.project([p.lon, p.lat]), r = map.getContainer().getBoundingClientRect(); return { x: r.x + q.x, y: r.y + q.y }; };
// For the tests: how many of these [lon, lat] points are on the map where
// it shows (mapClear), the map's centre, and the centre of the part that shows.
window.nvrFrame = pts => {
  if (!map) return null;
  const c = lastClear ?? mapClear(), W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
  const q = pts.map(p => map.project(p));
  return { n: pts.length, clear: q.filter(p => p.x >= c.left && p.x <= W - c.right && p.y >= c.top && p.y <= H - c.bottom).length, onMap: q.filter(p => p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H).length, zoom: +map.getZoom().toFixed(2), center: [+map.getCenter().lng.toFixed(3), +map.getCenter().lat.toFixed(3)], seen: (u => [+u.lng.toFixed(3), +u.lat.toFixed(3)])(map.unproject([(c.left + W - c.right) / 2, (c.top + H - c.bottom) / 2])), c };
};
window.nvrLayerOrder = () => map?.getStyle().layers.map(l => l.id);
// The drawing order with the layers the style list leaves out (the forecast colour, the heat).
window.nvrDrawOrder = () => (map?.style?._order ? [...map.style._order] : null);
// For the tests: move the map to a centre.
window.nvrFly = c => map?.jumpTo({ center: c });
// For the warnings tests: a centre and a zoom, as a visitor looking at one part of the Bay.
window.nvrJump = (c, zoom) => map?.jumpTo({ center: c, zoom });
// The quality tier: how it was chosen and every step down (tests, ?quality=probe).
window.nvrQuality = { info: () => QUALITY.info(), imagery: () => imagery.state(), depth: () => depthShade.state(), shore: () => shore.state(), seafloor: () => seafloor.state(), stepDown: why => QUALITY.stepDown(why) };
// The crossfades (xfade.js): running, how many have ended, the last one.
window.nvrXfade = { state: () => xf.state() };
// For the tests: whether the marks fade on this visit, and whether the spot dots have High's paint (Stage 4).
window.nvrMarks = () => ({ fx: marksFx(), spotHigh, numbers: fc.numberStats?.() || null });
// For the tests: how many times the labels have been sorted (declutter).
window.nvrDeclutters = () => declutters;
// The first load (intro.js): its mode and phase.
window.nvrIntro = { state: () => intro.state() };
// The bottom sheet's slides (sheetfx.js): on, running, how many have ended.
window.nvrSheetFx = { state: () => sfx.state() };
// The map's camera, for the test that it stays flat and north up.
window.nvrCamera = () => (map ? { bearing: map.getBearing(), pitch: map.getPitch(), maxPitch: map.getMaxPitch() } : null);
window.nvrView = () => (map ? { zoom: map.getZoom(), lng: map.getCenter().lng, lat: map.getCenter().lat } : null);
// For the tests: the group shown, its part of the Bay chosen, and how many spots it has.
window.nvrGroup = () => (GROUP ? { id: GROUP.id, region, spots: places?.spots.length ?? 0, switching } : null);
function maybeTour() {
  if (QS.get('tour') === '0') return;
  // From a social link: the landing card, once, and never the tour as well.
  if (FROM_SOCIAL && !joined && !store.get(SOCIAL_KEY, false)) {
    store.set(SOCIAL_KEY, true); store.set(TOUR_KEY, TOUR_EDITION);
    return setTimeout(() => { if (tourAt < 0 && !$('#tour')) tourStart([SOCIAL]); }, 600);
  }
  if (store.get(TOUR_KEY, 0) >= TOUR_EDITION) return;
  if (QS.get('joined') || QS.get('joinerr') || HASH.get('spot') || LINK_FC) return;
  // Wait until the opening layer has settled (the waves are on, or they could
  // not be loaded and the box was unticked), so the tour talks about what is
  // actually on screen. Give up waiting after 10 seconds.
  const box = () => document.querySelector('#layer-list input[data-layer="fc-waves"]');
  let tries = 0;
  const go = () => {
    if (tourAt >= 0 || $('#tour')) return;
    const settled = wavesOn() || !box()?.checked || tries++ > 20;
    if (settled) tourStart(); else setTimeout(go, 500);
  };
  setTimeout(go, 1200);
}

// One group's files: its ratings index, report and places (the places it
// keeps "hidden" are never read: places.spots only), its stations' positions,
// and the wind and warning flags (optional: the ratings show without them).
async function fetchGroup(g) {
  // All asked for at once (load times, 18 Dec 2026): one wait, not four in a row.
  // The hourly light file (live.js) with them: always from the network,
  // never a saved copy, and used only when it is for the same update.
  const liveAt = livePath(gfile('report', g)), liveRes = fetch(liveAt, { cache: 'no-store' }).catch(() => null);
  const [ix, rep, pl, pos, cond, mz, water] = await Promise.all([
    getJson(`${gfile('ratings', g)}/index.json`), getJson(gfile('report', g)), getJson(gfile('places', g)),
    getJson(`${gfile('ratings', g)}/stations.json`).catch(() => ({})),
    getJson(`${gfile('rules', g)}/conditions.json`).catch(() => null),
    g.files.zones ? getJson(gfile('zones', g)).catch(() => null) : null,
    groupWater(g).catch(() => ({ water: WATER, fill: WATER_FILL })),
  ]);
  pl.spots = (pl.spots || []).filter(x => !x.hidden); pl.zones = pl.zones || [];
  // A slow light file never holds up the map: after LIVE_WAIT the map shows
  // without it, and the five-minute re-read adds it.
  const live = await loadLive(liveAt, rep, () => liveRes, { timeout: LIVE_WAIT });
  return { ix, rep, pl, pos, cond, mz, water, live, liveAt };
}
// Files a group will need next, asked for while its first files load, so
// they do not wait in line behind them (load times, 18 Dec 2026). Each is
// the same file the page asks for later, and is used from there: the
// species' ratings and rules (the one most likely to open), the forecast's
// index and table index, and the chart's header. A file asked for here and
// not used costs bytes only; nothing shown comes from a guess.
function warmSpecies(g, sp) {
  if (!/^[a-z-]+$/.test(sp || '')) return;
  const k = `${g.id}/${sp}`;
  const r = cache.ratings[k] ||= getJson(`${gfile('ratings', g)}/${sp}.json`).then(normalise);
  const u = cache.rules[k] ||= getJson(`${gfile('rules', g)}/${sp}.json`);
  for (const [c, q] of [[cache.ratings, r], [cache.rules, u]]) q.catch(() => { if (c[k] === q) delete c[k]; });
}
const preloaded = new Set();
function preload(href) {
  const u = new URL(href, location.href).href;
  if (preloaded.has(u) || document.querySelector(`link[rel=preload][href="${CSS.escape(href)}"]`)) return;
  preloaded.add(u);
  document.head.append(h('link', { rel: 'preload', as: 'fetch', href: u, crossorigin: 'anonymous' }));
}
function warmGroup(g, sp) {
  warmSpecies(g, sp);
  const f = g.files.forecast ? gfile('forecast', g) : 'fc';
  preload(`${f}/meta.json`); preload(`${f}/tables/index.json`);
  pmLib.then(() => warmChart(g)).catch(() => {});
  // Another group's water outline, asked for with its data: the heat and
  // the forecast colour wait for it (hotgl.js, fcgl.js), so it should be in
  // when the group is shown. Not for the opening group: its outline comes
  // with the map, not ahead of the page's own files.
  if (GROUP && GROUP.id !== g.id && g.files.water) { const im = new Image(); im.decoding = 'async'; im.src = new URL(gfile('water', g), location.href).href; }
  // The map's label font, which every group's chart names use.
  if (!GROUP) preload('glyphs/Open%20Sans%20Bold/0-255.pbf');
}
// The chart's protocol, made once, and each group's chart file opened (its
// header read) as soon as the map library is in: the map then reads its
// tiles from the same open file.
let pmProto = null, pmAdded = false;
function pmProtocol() {
  pmProto ||= new pmtiles.Protocol();
  if (!pmAdded && window.maplibregl) { maplibregl.addProtocol('pmtiles', pmProto.tile); pmAdded = true; }
  return pmProto;
}
function warmChart(g) {
  if (!g.files.tiles) return;
  const url = new URL(gfile('tiles', g), location.href).href, pr = pmProtocol();
  if (pr.tiles?.has?.(url)) return;
  const p = new pmtiles.PMTiles(url); pr.add(p); p.getHeader().catch(() => {});
}
// The species a visit opens on, as start() picks it once the index is in.
const openingSpecies = () => HASH.get('species') || (localStorage.getItem('nvr-hot-species') ? species : 'striped-bass');
function useGroup(g, d) {
  GROUP = g; index = d.ix; rated = d.rep; report = withLive(d.rep, d.live); liveAt = d.liveAt; places = d.pl; POS = d.pos; COND = d.cond; MZ = d.mz; GW = d.water; GFILL.set(g.id, GW.fill);
  gnis = null; firstNote = null; dayAtMemo.clear();
  if (setWater(GW.water) && map) waterImage().addEventListener('load', () => map?.triggerRepaint(), { once: true });
  { const sb = index.species.find(x => x.species === 'striped-bass'); if (sb && !sb.rated) firstNote = sb; }
  if (!index.species.some(x => x.species === species)) species = index.species.some(x => x.species === 'striped-bass') ? 'striped-bass' : index.species[0].species;
}
// Show another group's dataset: its spots, heat, lists, Conditions,
// Report, warnings, forecast, tap card and search. `region` is the part of
// the Bay chosen ('all' for all of the group); `fit` moves the map to it.
let switching = false, switchSeq = 0, liveAt = null;
async function switchGroup(id, { region: rg = 'all', fit = true } = {}) {
  const g = groupById(id); if (!g || g.id === GROUP?.id) return;
  const seq = ++switchSeq; switching = true;
  warmGroup(g, species);
  let d;
  try { d = await fetchGroup(g); } catch {
    if (seq === switchSeq) switching = false;
    failedGroup.set(g.id, Date.now());
    // One note for the group, however often it fails: a new one replaces the old.
    const note = pill('info', `${g.name} could not be loaded. Try again with a signal.`); note.dataset.failedGroup = g.id;
    const old = [...$('#banners').querySelectorAll('.pill[data-failed-group]')].find(x => x.dataset.failedGroup === g.id);
    if (old) old.replaceWith(note); else $('#banners').append(note);
    return;
  }
  if (seq !== switchSeq) return;
  failedGroup.delete(g.id);
  const fcWas = await fc.reset();
  useGroup(g, d);
  saveView({ group: g.id });
  region = rg; store.set('nvr-hot-region', region);
  if (ctx?.kind !== 'join') { ctx = null; selected = null; }
  showAll = false; lastView = null; closeTapCard();
  addGroupMap(g);
  await loadSpecies(species);
  await fc.loadMeta().catch(() => null);
  buildTimeline(); renderBar(); fc.setTime(barAt());
  // The forecast the visitor wants now: on High a choice can still be on its
  // way (its picture loading) when the group changes; it wins over the one
  // on before, and its own wait is cancelled.
  const fcPend = [...pend.keys()].some(k => LAYERS.find(x => x.id === k)?.fc);
  const back = fcPend ? LAYERS.find(l => l.fc && wantOn(l))?.id || null : fcWas;
  if (fcPend && back && back === fcWant) { fcSeq++; fcWant = null; }
  if (back) { const ok = await setLayer(back, true); if (ok === false) setLayer(back, false); syncTicks(); }
  else if (fcPend) syncTicks();
  if (map?.getSource('stations')) {
    map.getSource('stations').setData(stationsGeo());
    map.getSource('landmarks')?.setData(landmarksGeo());
  }
  refreshMap(); renderMarkers(); renderPanel(); renderBanners(); renderWarnBar();
  if (fit && map) { fitRegion(region); map.once('moveend', () => { switching = false; }); setTimeout(() => { switching = false; }, 2500); } else switching = false;
  document.body.dataset.group = g.id;
}
// The group a visit opens on: a #region= link's, else the one kept on this
// device, else the first listed (Maryland's).
function openingGroup() {
  if (LINK_REGION && groupOf(LINK_REGION)) return groupById(groupOf(LINK_REGION));
  if (saved.group && groupById(saved.group)) return groupById(saved.group);
  const kept = store.get('nvr-hot-region', 'all');
  if (kept !== 'all' && groupOf(kept)) return groupById(groupOf(kept));
  return firstGroup();
}

// Whether this visit asks for a group other than Maryland's before
// data/regions.json is in: a #region= or ?region= link, or a group or part
// of the Bay kept on this device, that Maryland's built-in list does not know.
// (The same test as index.html's, which skips Maryland's preloads.)
function wantsOtherGroup() {
  if (LINK_REGION && groupOf(LINK_REGION)) return false;
  if (LINK_REGION && LINK_REGION !== 'all') return true;
  if (saved.group) return !groupById(saved.group);
  const kept = store.get('nvr-hot-region', 'all');
  return kept !== 'all' && !groupOf(kept);
}
// data/regions.json is in (after Maryland has opened): the group shown is
// taken from the new list, the other groups' chips are added and the map may
// be moved over their water. Nothing of theirs is loaded until one is shown.
function regionsArrived() {
  if (!GROUP) return;
  const g = groupById(GROUP.id); if (g) GROUP = g;
  if (allGroups().length < 2) return;
  renderChips();
  map?.setMaxBounds(MAX_BOUNDS());
  fillGaps();
}

// A spot link at first load: on High, under the intro's black, the map
// jumps there (the fades show it arriving); otherwise it flies as before.
function openSpotLink(id) {
  if (!intro.holding()) return select(id);
  select(id, { fly: false });
  const p = placeById(id); if (p) map.jumpTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), p.type === 'ground' ? 11 : 12.5) });
}
// The first load on High, with the outline (intro.js): the picture fades in as
// soon as the background's own tiles for the view are in, without waiting for
// MapLibre's load event, which comes only once every source is in (the place
// names and their letters too): measured on slow 4G, 2.7 s after the
// satellite, so the picture came later than without the intro. Over the
// satellite, its tiles and the water fill picture (the water it has no
// picture of), as Stage 2 showed them: the charts' finer water follows when
// its tiles are in, the largest on the page (in 4.5 s after the satellite on
// slow 4G). Over Map, its tiles; over Dark, the charts' and the fill, as the
// charts are its picture. Each tiled one must have had a tile arrive, as a
// source with none asked for yet counts as loaded. Also under plain black
// for a saved view zoomed in close, which the map opens on and stays on. Not
// when the map moves once it has loaded: a spot or forecast link goes to its
// place, and a part of the Bay without a saved view is framed (fitRegion);
// the picture would show the wrong place first.
function earlyPicture() {
  const moves = LINK_SPOT || LINK_FC || (region !== 'all' && !savedAt());
  if (intro.phase() !== 'wait' || moves) return;
  const chart = `bay${SUF(GROUP)}`, fill = `waterfill${SUF(GROUP)}`, got = new Set();
  const want = () => (base === 'topo' ? ['usgsTopo'] : base === 'sat' ? ['usgsImg', fill] : [chart, fill]).filter(id => map.getSource(id));
  const check = e => {
    if (intro.phase() !== 'wait') return map.off('sourcedata', check);
    if (e.tile) got.add(e.sourceId);
    if (!e.isSourceLoaded) return;
    const ids = want();
    if (ids.length && ids.every(id => (id === fill || got.has(id)) && map.isSourceLoaded(id))) { map.off('sourcedata', check); intro.reveal(null); }
  };
  map.on('sourcedata', check);
}
// The first load on High (intro.js): the outline where the map will open on
// the group's view or a saved view not zoomed in close; plain black for a
// link, a part of the Bay, or a close saved view.
function startIntro() {
  if (!QUALITY.on('intro') || map) return;
  const at = savedAt(), el = $('#map');
  const linked = LINK_SPOT || LINK_FC || LINK_REGION || (region !== 'all' && !at) || (at && at.zoom > 9);
  const c = GW.fill?.coordinates, view = at ? { center: at.center, zoom: at.zoom } : { bounds: groupView(GROUP), padding: 10 };
  const camFor = (W, H) => (!linked && c && W && H ? openingCamera({ W, H, ...view, maxBounds: MAX_BOUNDS() }) : null);
  const W = el.clientWidth, H = el.clientHeight, cam = camFor(W, H);
  const src = GW.fill?.src && /water-fill/.test(GW.fill.src) ? GW.fill.src.replace('water-fill', 'water-outline') : null;
  intro.start({ m: cam && src ? 'outline' : 'black', wrap: $('#mapwrap'), src, corners: c, cam, W, H });
  // The sheet finds its height after this: the outline moves with the map's
  // area until the map exists and places it itself.
  if (intro.mode() === 'outline' && typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => { if (map || intro.phase() !== 'wait') return ro.disconnect(); intro.place(camFor(el.clientWidth, el.clientHeight), el.clientWidth, el.clientHeight); });
    ro.observe(el);
  }
}
async function start() {
  // Maryland opens at once, as before data/regions.json existed: its list is
  // built in (regions.js MD_DEFAULT), and the file, asked for at the same
  // time, only adds the other groups. A link or a kept choice that names
  // another group waits for the file.
  const regionsP = loadRegions('../data/regions.json');
  if (wantsOtherGroup()) await regionsP;
  let first = openingGroup(), d;
  warmGroup(first, openingSpecies());
  try { d = await fetchGroup(first); } catch {
    // Another group's files missing: open on the first listed instead.
    if (first.id !== firstGroup().id) { try { first = firstGroup(); d = await fetchGroup(first); } catch { d = null; } }
    if (!d) {
      $('#banners').replaceChildren(pill('info', 'The Hot Map could not be loaded, and there is no copy saved on this device. Try again with a signal.'));
      return;
    }
  }
  useGroup(first, d);
  document.body.dataset.group = first.id;
  if (LINK_REGION && groupOf(LINK_REGION) === first.id) region = LINK_REGION;
  if (region !== 'all' && groupOf(region) !== GROUP.id) region = 'all';
  startIntro();
  // The group is kept with the view (a Maryland visitor's saved view is left as it was).
  if (saved.group ? saved.group !== GROUP.id : GROUP.id !== firstGroup().id) saveView({ group: GROUP.id });
  // First visit: striped bass, always (owners, 14 Dec 2026), even on a day it
  // is not rated; the map then says why and offers the other fish. A
  // visitor's own choice is remembered.
  if (!localStorage.getItem('nvr-hot-species') || !index.species.some(s => s.species === species)) {
    species = index.species.some(s => s.species === 'striped-bass') ? 'striped-bass' : index.species[0].species;
  }
  const hash = HASH;
  if (hash.get('species') && index.species.some(s => s.species === hash.get('species'))) species = hash.get('species');
  applyHeat();
  const tickBox = l => h('label', h('input', { type: 'checkbox', 'data-layer': l.id, checked: l.on }), l.short || l.label);
  $('#layer-list').replaceChildren(
    ...LAYER_GROUPS.map(([g, name]) => h('fieldset.grp', h('legend', name), ...LAYERS.filter(l => l.group === g).map(tickBox))),
    h('fieldset.grp', h('legend', 'On the map'),
      h('label', h('input', { type: 'checkbox', 'data-heat': '', checked: heatOn }), 'Hot Map heat and dots'),
      ...LAYERS.filter(l => l.group === 'other').map(tickBox)),
    h('fieldset.base', h('legend', 'Background'), ...BASES.map(([v, label]) => h('label', h('input', { type: 'radio', name: 'base', value: v, 'data-base': '', checked: v === base }), label))),
    h('p.base-note', { id: 'base-note', hidden: '' }));
  $('#layers').addEventListener('change', e => {
    if (e.target.dataset.layer) Promise.resolve(userLayer(e.target.dataset.layer, e.target.checked)).then(syncTicks);
    if ('heat' in e.target.dataset) { heatOn = e.target.checked; saveView({ heat: heatOn }); applyHeat(); }
    if (e.target.name === 'base') setBase(e.target.value);
    syncTicks(); moreCue();
  });
  await loadSpecies(species);
  // The forecast's hours join the bar once its index file is in; the bar
  // then opens on the hour plan 1h asks for.
  await fc.loadMeta().catch(() => null);
  buildTimeline(); openingHour();
  // The hour the visitor chose last time, if it is still ahead and still on
  // the bar; otherwise the opening hour above (now, or tomorrow morning after
  // the evening update). A shared spot link opens as sent.
  if (!LINK_SPOT && Number.isFinite(saved.t) && saved.t > hourStart() && TL.includes(saved.t)) { ti = TL.indexOf(saved.t); morning = null; hour = hourFor(TL[ti]); }
  renderBar(); fc.setTime(barAt()); refreshMap(); renderPanel();
  resumeNear();
  renderBanners();
  renderJoinbar();
  firstSpotsP.then(s => { firstSpots = s; showSpots(); });
  // Back from the store's sign-up: say how it went, in the sign-up panel.
  if (EMBED && (QS.get('joined') === '1' || QS.get('joinerr') === '1' || QS.get('join') === '1')) openJoin('');
  const spot = hash.get('spot') && placeById(hash.get('spot')) ? hash.get('spot') : null;
  // The spot open last time, unless a link or the sign-up says otherwise.
  const back = !spot && !LINK_FC && !(EMBED && (QS.get('joined') === '1' || QS.get('joinerr') === '1' || QS.get('join') === '1')) && saved.spot && placeById(saved.spot) ? saved.spot : null;
  viewTracked = true;
  if (spot) select(spot, { fly: false }); else if (back) select(back, { fly: false });
  // A spot sent as a link opens its card on a phone (half the sheet), so
  // the first tap on the sheet's head stays on that spot.
  if (spot && !wide()) setSheet('half');
  // A forecast table link opens that table.
  if (!spot && LINK_FC) openFc(LINK_FC, { remember: false });
  // A link opened while the map is already open (only the #part changes).
  addEventListener('hashchange', () => {
    // #region=<id>: that part of the Bay, from its own group. A table link
    // with a region (a Virginia buoy's) opens the table once that group is
    // the one shown.
    const rg = new URLSearchParams(location.hash.slice(1)).get('region');
    const f = parseFcLink(new URLSearchParams(location.hash.slice(1)).get('fc'));
    const openLink = () => { openFc(f, { remember: false }); const p = f.kind === 'point' ? f : posOfId(f.id); if (p && document.body.dataset.mapReady) flyNear([p.lon, p.lat], 9.5); };
    if (rg && groupOf(rg)) {
      if (groupOf(rg) !== GROUP.id) { switchGroup(groupOf(rg), { region: rg, fit: !f }).then(() => { if (f && GROUP.id === groupOf(rg)) openLink(); }); return; }
      if (rg !== region) { region = rg; store.set('nvr-hot-region', region); ctx = null; selected = null; lastView = null; renderPanel(); refreshMap(); if (!f) fitRegion(region); }
      if (f) openLink();
      return;
    }
    if (f) { openLink(); return; }
    const id = new URLSearchParams(location.hash.slice(1)).get('spot');
    if (!id || !placeById(id) || (ctx?.kind === 'spot' && ctx.id === id)) return;
    // Flies once the map has loaded (map.loaded() is false whenever a tile or
    // a source is still loading, which kept these links from moving the map).
    select(id, { fly: !!document.body.dataset.mapReady }); if (!wide() && sheet === 'closed') setSheet('half');
  });
  regionsP.then(regionsArrived);
  document.body.dataset.ready = '1';
  mapLib.then(() => { initMap(); if (!here && !ctx && tab === 'spots') { renderLists(); renderTable(); } if (spot) map.once('load', () => openSpotLink(spot)); map.once('load', maybeTour); })
    .catch(() => { intro.finish(); $('#banners').append(pill('info', 'The map itself could not be loaded. Top spots and the plain list in the Spots tab still work.')); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  // While the page stays open: ages every minute; the bar moves on when the
  // hour turns; warnings that have ended drop off every five minutes.
  let lastHour = hourStart(), lastCheck = Date.now();
  const warnSig = () => JSON.stringify((alertsInForce(report.alerts) || []).map(a => [a.event, a.until, a.zones]));
  let lastWarn = warnSig();
  setInterval(() => {
    refreshAges();
    for (const m of markers) { const el = m.getElement(), t = el.dataset.measuredMk; if (t) el.textContent = el.textContent.replace(/[^·]*$/, ` ${measuredText(t)}`); }
    if (hourStart() !== lastHour) { lastHour = hourStart(); buildTimeline(); renderBar(); refreshMap(); fc.setTime(barAt()); renderPanel(); }
    // A warning that ends leaves the warnings bar and screen, the Report, the grade flags in
    // the lists and an open spot's "Working against it" together (red team
    // P2, plan 1c), keeping the reader's place in the sheet.
    if (Date.now() - lastCheck >= 300000) {
      lastCheck = Date.now();
      // The hourly light file, read again: a newer one for the same update
      // replaces the readings and warnings shown (never the ratings).
      const g = GROUP, was = rated;
      if (liveAt) loadLive(liveAt, was, undefined, { timeout: 60000 }).then(live => {
        if (!live || g !== GROUP || was !== rated || live.checked_at === report.live?.checked_at) return;
        report = withLive(rated, live);
        renderMarkers(); map?.getSource('stations')?.setData(stationsGeo());
        const body = $('#sheet-body');
        // The reader's place is kept: open sections stay open, the sheet
        // stays where it was scrolled, and the waiting-list form (what is
        // typed in it) is never drawn again. A station keeps its forecast.
        keepPlace(body, () => {
          if (ctx?.kind === 'spot') renderCtx();
          else if (ctx?.kind === 'station') renderCtx({ keepFc: true });
          else if (!ctx) renderTab();
        }, body);
        // renderBanners also draws the header (renderUpd), so it names the
        // new readings' time at once; renderTab redraws About's sentence.
        renderBanners(); renderPeek(); lastWarn = warnSig();
      }, () => {});
      renderBanners(); renderUpd();
      const sig = warnSig();
      if (sig !== lastWarn) {
        lastWarn = sig;
        const body = $('#sheet-body');
        keepPlace(body, () => { if (ctx?.kind === 'spot') renderCtx(); else if (!ctx && tab === 'spots') { renderLists(); renderTable(); } else if (!ctx && tab === 'report') renderReport(); }, body);
      } else if (!ctx && tab === 'report') { const body = $('#sheet-body'); keepPlace(body, renderReport, body); }
      renderPeek();
    }
  }, 60000);
}
start();

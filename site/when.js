// Times on the Bay report and the Hot Map, always Maryland time.
//
// A measured value always carries when it was measured and how long ago:
// "7:12 am, 5 h ago" (red team P1: readings 13 hours old read as current).
// The day is named when it is not today ("Mon 7:12 am, 14 h ago"), and the
// date when it is a week or more back. Pages refresh the ages every minute
// (refreshAges), so a page left open never shows a stale "5 min ago".
import { regionName, allRegions } from './regions.js';
export const TZ = 'America/New_York';
const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const WDAY = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const DATE = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
const YMD = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const ms = t => (typeof t === 'number' ? t : t instanceof Date ? t.getTime() : Date.parse(t));
export const clock = t => CLOCK.format(new Date(ms(t))).toLowerCase().replace(':00', '');
export const weekday = t => WDAY.format(new Date(ms(t)));
export const ymd = t => YMD.format(new Date(ms(t)));

// "just now", "25 min ago", "5 h ago", "3 days ago".
export function ago(diff) {
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.floor(m / 60);
  if (hr < 48) return `${hr} h ago`;
  return `${Math.floor(hr / 24)} days ago`;
}

// The time a value was measured, with its age.
export function measured(t, now = Date.now()) {
  const at = ms(t);
  if (!Number.isFinite(at)) return 'time not given';
  const same = ymd(at) === ymd(now), days = (now - at) / 86400000;
  const when = same ? clock(at) : days < 6 ? `${weekday(at)} ${clock(at)}` : `${weekday(at)} ${DATE.format(new Date(at))}, ${clock(at)}`;
  // A clock a little behind the station's: no age rather than a wrong one.
  return at > now + 60000 ? when : `${when}, ${ago(Math.max(0, now - at))}`;
}

// A reading measured more than 2 hours ago is marked "old", a short word
// beside its time (owners, 18 Dec 2026: the light refresh). Readings now
// come in every hour, so one 2 hours behind is a station that has fallen
// behind, and says so.
export const OLD_AFTER = 2 * 3600000;
export const isOld = (t, now = Date.now()) => { const at = ms(t); return Number.isFinite(at) && now - at > OLD_AFTER; };
// The plain-text form, for a label that is one string: "9:12 am, 3 h ago, old".
export const measuredText = (t, now = Date.now()) => `${measured(t, now)}${isOld(t, now) ? ', old' : ''}`;

// The same, as an element whose age keeps up while the page is open. An old
// reading gets the word "old" beside it (span.old, the element after it).
export function measuredEl(h, t) {
  const at = new Date(ms(t)).toISOString();
  const el = h('span.ago', { 'data-measured': at }, measured(at));
  if (!isOld(at)) return el;
  const both = document.createDocumentFragment();
  both.append(el, ' ', oldEl(h));
  return both;
}
const oldEl = (h = null) => {
  if (h) return h('span.old', { title: 'Measured more than 2 hours ago' }, 'old');
  const s = document.createElement('span'); s.className = 'old'; s.title = 'Measured more than 2 hours ago'; s.textContent = 'old'; return s;
};
export function refreshAges(root = document) {
  for (const el of root.querySelectorAll('[data-measured]')) {
    const t = measured(el.dataset.measured);
    if (el.textContent !== t) el.textContent = t;
    // A reading that turns 2 hours old while the page is open is marked then.
    const next = el.nextElementSibling, has = !!next?.classList.contains('old');
    if (isOld(el.dataset.measured) && !has) el.after(' ', oldEl());
  }
}

// Text that names measured times inside a sentence (the reasons beside a
// rating are built as plain text): each time is marked with mark(iso) and
// turned into a live element by withAges, or into plain words by plainAges.
const OPEN = '\u0001', CLOSE = '\u0002';
const MARKED = new RegExp(`${OPEN}([^${CLOSE}]*)${CLOSE}`, 'g');
export const mark = t => `${OPEN}${new Date(ms(t)).toISOString()}${CLOSE}`;
export function withAges(h, text) {
  const out = []; let last = 0;
  for (const m of String(text).matchAll(MARKED)) { out.push(text.slice(last, m.index), measuredEl(h, m[1])); last = m.index + m[0].length; }
  out.push(String(text).slice(last));
  return out.filter(x => x !== '');
}
export const plainAges = text => String(text).replace(MARKED, (_, t) => measured(t));

// The Weather Service's warnings still in force at `now`: one ends at its
// event end, or at the product's expiry when the event has no end (red team
// P2: warnings already over were shown as in force). The same warning for
// the same area is shown once, also when the Weather Service reissues it
// with a new end time: the latest end is kept, with that issue's words.
//
// The Weather Service's own message types (CAP messageType) are followed:
// a cancellation ('Cancel', or words saying the warning "has been
// cancelled", as the 15 Dec 2026 records say) is never shown as in force,
// and takes away the messages it names (refs), or, when it names none, the
// earlier issue of the same warning for the same area with the same end.
// An 'Update' replaces the messages it names, or, when it names none, the
// earlier issue of the same warning for the same area, whatever their end.
const CANCELLED = /\b(?:has|have) been cancell?ed\b|\bis (?:now )?cancell?ed\b/i;
export const isCancel = a => a?.messageType === 'Cancel' || CANCELLED.test(`${a?.headline || ''}\n${a?.description || ''}`);
const keyOf = a => [a.event, a.area || [...(a.regions || [])].sort().join(',')].join('|');
const endOf = a => a.until || a.ends || a.expires || null;
const sentAt = a => (a.sent ? Date.parse(a.sent) : -Infinity);
export function alertsInForce(alerts, now = Date.now()) {
  if (!alerts) return alerts;
  // Oldest message first, so a later Update or Cancel acts on the earlier ones.
  const list = alerts.map((a, n) => ({ a, n })).sort((x, y) => sentAt(x.a) - sentAt(y.a) || x.n - y.n).map(x => x.a);
  const gone = new Set(), idsOf = a => [a.id, ...(a.ids || [])].filter(Boolean);
  const live = [];
  for (const a of list) {
    const refs = a.refs || a.references || [];
    const cancel = isCancel(a), update = !cancel && a.messageType === 'Update';
    if (cancel || update) {
      if (refs.length) for (const r of refs) gone.add(r);
      else for (const b of live) if (keyOf(b) === keyOf(a) && sentAt(b) <= sentAt(a) && (update || endOf(b) === endOf(a))) gone.add(b);
    }
    if (!cancel) live.push(a);
  }
  const out = new Map();
  for (const a of live) {
    if (gone.has(a) || idsOf(a).some(id => gone.has(id))) continue;
    const until = endOf(a);
    if (until && Date.parse(until) <= now) continue;
    const key = keyOf(a);
    const had = out.get(key);
    const zones = [...new Set([...(had?.zones || []), ...(a.zones || [])])], regions = [...new Set([...(had?.regions || []), ...(a.regions || [])])];
    if (had && !(until && (!had.until || Date.parse(until) > Date.parse(had.until)))) { had.zones = zones; had.regions = regions; continue; }
    out.set(key, { ...a, until, zones, regions });
  }
  return [...out.values()];
}
// A part of the Bay's name, from data/regions.json (regions.js).
const REGION_NAME = new Proxy({}, { get: (_, id) => (typeof id === 'string' ? regionName(id) : undefined) });
// Where a warning applies: the Weather Service's own area text, or the parts
// of the Bay when an older report did not keep it.
export const alertArea = a => a.area || (a.regions || []).map(r => REGION_NAME[r] || r).join(', ') || 'area not given';
export const alertUntil = a => (a.until ? `until ${weekday(a.until)} ${clock(a.until)}` : 'end time not given');

// The warnings screen's list, kept short when many are in force
// (Corey, 15 Dec 2026: "they just fill up the screen"): warnings with the
// same event and the same end time are one line naming every part of the
// Bay they cover, in the order Upper, Middle, Lower Bay, Tidal Potomac.
// Each warning in the group keeps its own Weather Service area and link.
// Takes warnings already through alertsInForce. The most serious kind comes
// first: a Warning before a Watch before an Advisory, then by the Weather
// Service's own severity, then the earliest end.
// Maryland's four first, then any other group's parts in the list's order.
const MD_BAY = ['upper', 'middle', 'lower', 'potomac'];
const partOrder = () => [...MD_BAY, ...allRegions().map(r => r.id).filter(id => !MD_BAY.includes(id))];
const SEVERITY = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
export const alertRank = a => (/Warning/i.test(a.event) ? 30 : /Watch/i.test(a.event) ? 20 : /Advisory/i.test(a.event) ? 10 : 0) + (SEVERITY[a.severity] || 0);
export function alertGroups(alerts) {
  const out = new Map();
  for (const a of alerts || []) {
    const key = `${a.event}|${a.until ? Date.parse(a.until) : ''}`;
    if (!out.has(key)) out.set(key, { event: a.event, until: a.until || null, rank: 0, regions: [], alerts: [] });
    const g = out.get(key);
    g.alerts.push(a); g.rank = Math.max(g.rank, alertRank(a));
    for (const r of a.regions || []) if (!g.regions.includes(r)) g.regions.push(r);
  }
  const PART_ORDER = partOrder(), far = PART_ORDER.length + 9;
  const first = g => Math.min(...g.regions.map(r => (PART_ORDER.includes(r) ? PART_ORDER.indexOf(r) : far)), far);
  for (const g of out.values()) g.regions.sort((a, b) => PART_ORDER.indexOf(a) - PART_ORDER.indexOf(b));
  return [...out.values()].sort((a, b) => b.rank - a.rank || (a.until ? Date.parse(a.until) : Infinity) - (b.until ? Date.parse(b.until) : Infinity) || first(a) - first(b));
}
// "Upper, Middle and Lower Bay, Tidal Potomac"; "Lower Bay"; "Middle Bay,
// Tidal Potomac". Another group's parts follow by name ("Bay Mouth, York River").
export function bayParts(regions) {
  const bay = MD_BAY.slice(0, 3).filter(r => regions.includes(r)).map(r => REGION_NAME[r].replace(' Bay', ''));
  const out = [];
  if (bay.length) out.push(`${bay.length > 1 ? `${bay.slice(0, -1).join(', ')} and ${bay.at(-1)}` : bay[0]} Bay`);
  if (regions.includes('potomac')) out.push(REGION_NAME.potomac);
  for (const id of partOrder().slice(MD_BAY.length)) if (regions.includes(id) && REGION_NAME[id]) out.push(REGION_NAME[id]);
  return out.join(', ');
}
// Where one line of the list applies: the parts of the Bay, else the Weather
// Service's own area when there is one warning, else how many areas. When
// some warnings in the line name parts of the Bay and others do not, the
// others are counted ("Upper Bay + 1 other area"), never left out.
export function groupArea(g) {
  const parts = bayParts(g.regions);
  if (!parts) return g.alerts.length === 1 ? alertArea(g.alerts[0]) : `${g.alerts.length} areas, see Details`;
  const known = partOrder(), other = g.alerts.filter(a => !(a.regions || []).some(r => known.includes(r))).length;
  return other ? `${parts} + ${other} other area${other > 1 ? 's' : ''}` : parts;
}
// The one warnings bar over the map (Corey, 16 Dec 2026: "give me the
// warning for that specific area ... one warning at a time ... one bar at
// the top of the screen"). It names the most serious warning in force for
// the part of the Bay in view: a Warning before a Watch before an Advisory,
// then the Weather Service's severity, then the earliest end.
//
// `here` is where the visitor is looking, as the page itself names it: the
// part of the Bay its summary line and spot card show (regionView), with
// that part's Weather Service marine zones (config/stations.json regions,
// as marine-zones.json `part` lists them), so the bar never names another
// part of the Bay than the page below it (16 Dec 2026: Prison Point, a
// Lower Bay place in zone ANZ542, read "Middle Bay" over a "Lower Bay"
// card). A warning covers it when its zones include one of those zones; a
// warning kept without zones covers it when its parts of the Bay include
// that part. (`here` may also be one zone, { zone, part }: zoneUnder.)
const hereZones = here => here?.zones || (here?.zone ? [here.zone] : []);
export const coversHere = (a, here) => {
  if (!here) return false;
  const zs = hereZones(here);
  return zs.length && a.zones?.length ? a.zones.some(z => zs.includes(z)) : (a.regions || []).includes(here.part);
};
// The part of the Bay `part` as the bar's `here`: its zones from
// marine-zones.json's `part`, plus `also` (the zone of a place open on the
// page, so the bar agrees with that place's own warning flag).
export function regionView(mz, part, also = []) {
  if (!part) return null;
  const zones = Object.entries(mz?.part || {}).filter(([, p]) => p === part).map(([z]) => z);
  return { part, zones: [...new Set([...zones, ...also.filter(Boolean)])], zone: null, name: REGION_NAME[part] || part };
}
const byRank = (a, b) => alertRank(b) - alertRank(a) || (a.until ? Date.parse(a.until) : Infinity) - (b.until ? Date.parse(b.until) : Infinity);
export const warningsHere = (alerts, here) => (alerts || []).filter(a => coversHere(a, here)).sort(byRank);
// "until 6 pm", or "until Tue 6 pm" when it ends on another day.
export const untilShort = (a, now = Date.now()) => (a.until ? `until ${ymd(a.until) === ymd(now) ? '' : `${weekday(a.until)} `}${clock(a.until)}` : 'end not given');
export const partName = part => REGION_NAME[part] || null;
// The bar's words, from warnings already through alertsInForce. "+N" is the
// number of OTHER lines the warnings screen lists (alertGroups: one line per
// kind and end time), so "+1 more" opens a screen of two lines (16 Dec
// 2026: "+7 more" opened a screen of two). The calm bar counts the same
// lines ("No warning here · 2 elsewhere").
// `fit` shortens it for a narrow screen, 0 the longest: 1 shortens "+3
// more" to "+3", 2 drops the part of the Bay, 3 drops the end time too.
// Returns null when no warning is in force (no bar at all). With `here`
// null (the map not drawn yet) it names the most serious anywhere, with no
// place.
export function warnBar(alerts, here, now = Date.now(), fit = 0) {
  if (!alerts?.length) return null;
  const mine = here ? warningsHere(alerts, here) : [...alerts].sort(byRank), top = mine[0] || null;
  const lines = alertGroups(alerts).length;
  const n = lines - (top ? 1 : 0);
  const more = n ? (fit >= 1 ? `+${n}` : `+${n} more`) : '';
  if (!top) {
    const text = fit >= 2 ? `${n} warning${n > 1 ? 's' : ''} elsewhere` : fit >= 1 ? `No warning here · ${n} elsewhere` : `No warning here · ${n} elsewhere on the Bay`;
    return { kind: 'calm', text, more: '', top: null, n, lines };
  }
  const where = partName(here?.part);
  const text = [top.event, fit < 2 && where ? where : null, fit < 3 ? untilShort(top, now) : null].filter(Boolean).join(' · ');
  return { kind: 'warn', text, more, top, n, lines };
}

// The zone under a point ([lng, lat]) from marine-zones.json's simplified
// shapes: the zone whose shape holds it, else the zone whose edge is
// nearest, if within `maxMiles` (the same 5 miles as a place's zone). Null
// when the file has no shapes or the point is farther from every zone.
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const polys = g => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []);
function edgeMiles([x, y], g) {
  const k = Math.cos((y * Math.PI) / 180); let best = Infinity;
  for (const p of polys(g)) for (const ring of p) for (let i = 1; i < ring.length; i++) {
    const ax = (ring[i - 1][0] - x) * k, ay = ring[i - 1][1] - y, bx = (ring[i][0] - x) * k, by = ring[i][1] - y;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy) * 69.05);
  }
  return best;
}
export function zoneUnder(mz, pt, maxMiles = 5) {
  if (!mz?.shapes) return null;
  const out = zone => ({ zone, part: mz.part?.[zone] || null, name: mz.zones?.[zone] || zone });
  for (const [zone, g] of Object.entries(mz.shapes)) if (polys(g).some(p => inRing(pt, p[0]) && !p.slice(1).some(h => inRing(pt, h)))) return out(zone);
  let best = null;
  for (const [zone, g] of Object.entries(mz.shapes)) { const d = edgeMiles(pt, g); if (!best || d < best.d) best = { zone, d }; }
  return best && best.d <= maxMiles ? out(best.zone) : null;
}

// Which update a file came from. Updates are named by their Maryland start
// time, e.g. "2026-12-14T19:45": "Mon 7:45 pm".
export function runName(run) {
  const id = typeof run === 'string' ? run : run?.id;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(id || '');
  if (!m) return null;
  const hr = Number(m[2]), wd = new Date(`${m[1]}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
  return `${wd} ${hr % 12 || 12}${m[3] === '00' ? '' : `:${m[3]}`} ${hr < 12 ? 'am' : 'pm'}`;
}

// "Updated 7:45 pm, next update 4:30 am", from the report's own run. When
// the next update is well overdue, say so rather than promise it, naming the
// first update that is missing (the one after the report's own) and its day
// when that is not today: "Updated Mon 7:45 pm. Tue 4:30 am update not in
// yet". Short, so it fits the time bar of a phone.
//
// A report from before updates carried their times (no next update named)
// is checked against the schedule itself: once the first scheduled update
// after it should have come in, plus the same 90 minutes, the line says
// "Updated 7:18 am. Newer update not in yet" rather than read as current.
export function updateLine(report, now = Date.now()) {
  const at = report?.generated_at;
  if (!at) return '';
  const day = ymd(at) === ymd(now) ? '' : `${weekday(at)} `;
  const next = report.run?.next;
  if (!next?.at) return now - nextUpdateAfter(at) > LATE_AFTER ? `Updated ${day}${clock(at)}. Newer update not in yet` : `Updated ${day}${clock(at)}`;
  const late = now - Date.parse(next.at) > LATE_AFTER;
  const nday = ymd(next.at) === ymd(now) ? '' : `${weekday(next.at)} `;
  return late ? `Updated ${day}${clock(at)}. ${nday}${next.label} update not in yet`
    : `Updated ${day}${clock(at)}, next update ${next.label}`;
}
export const LATE = /update not in yet$/;
const LATE_AFTER = 90 * 60000;

// The update times, minutes after Maryland midnight: 4:30 am, 12:30 pm and
// 7:45 pm (src/runs.mjs SLOTS; owners, 15 Dec 2026).
export const UPDATE_TIMES = [4 * 60 + 30, 12 * 60 + 30, 19 * 60 + 45];
const WALL = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
// The Maryland wall clock at t, as if it were UTC (for working out offsets).
function wall(t) {
  const p = Object.fromEntries(WALL.formatToParts(new Date(t)).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute);
}
// The moment the Maryland clock reads `min` minutes past midnight on `day`
// ("2026-12-14"), right on the days the clocks change.
function mdAt(day, min) {
  const want = Date.parse(`${day}T00:00:00Z`) + min * 60000;
  let t = want + 5 * 3600000;
  for (let i = 0; i < 2; i++) t += want - wall(t);
  return t;
}
// The first scheduled update after time t.
export function nextUpdateAfter(t) {
  const at = ms(t), day = ymd(at), next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  for (const d of [day, next]) for (const m of UPDATE_TIMES) { const u = mdAt(d, m); if (u > at) return u; }
  return NaN;
}

// Times on the Bay report and the Hot Map, always Maryland time.
//
// A measured value always carries when it was measured and how long ago:
// "7:12 am, 5 h ago" (red team P1: readings 13 hours old read as current).
// The day is named when it is not today ("Mon 7:12 am, 14 h ago"), and the
// date when it is a week or more back. Pages refresh the ages every minute
// (refreshAges), so a page left open never shows a stale "5 min ago".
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

// The same, as an element whose age keeps up while the page is open.
export function measuredEl(h, t) {
  const at = new Date(ms(t)).toISOString();
  return h('span.ago', { 'data-measured': at }, measured(at));
}
export function refreshAges(root = document) {
  for (const el of root.querySelectorAll('[data-measured]')) {
    const t = measured(el.dataset.measured);
    if (el.textContent !== t) el.textContent = t;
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
export function alertsInForce(alerts, now = Date.now()) {
  if (!alerts) return alerts;
  const out = new Map();
  for (const a of alerts) {
    const until = a.until || a.ends || a.expires || null;
    if (until && Date.parse(until) <= now) continue;
    const key = [a.event, a.area || [...(a.regions || [])].sort().join(',')].join('|');
    const had = out.get(key);
    const zones = [...new Set([...(had?.zones || []), ...(a.zones || [])])], regions = [...new Set([...(had?.regions || []), ...(a.regions || [])])];
    if (had && !(until && (!had.until || Date.parse(until) > Date.parse(had.until)))) { had.zones = zones; had.regions = regions; continue; }
    out.set(key, { ...a, until, zones, regions });
  }
  return [...out.values()];
}
const REGION_NAME = { upper: 'Upper Bay', middle: 'Middle Bay', lower: 'Lower Bay', potomac: 'Tidal Potomac' };
// Where a warning applies: the Weather Service's own area text, or the parts
// of the Bay when an older report did not keep it.
export const alertArea = a => a.area || (a.regions || []).map(r => REGION_NAME[r] || r).join(', ') || 'area not given';
export const alertUntil = a => (a.until ? `until ${weekday(a.until)} ${clock(a.until)}` : 'end time not given');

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
export function updateLine(report, now = Date.now()) {
  const at = report?.generated_at;
  if (!at) return '';
  const day = ymd(at) === ymd(now) ? '' : `${weekday(at)} `;
  const next = report.run?.next;
  if (!next?.at) return `Updated ${day}${clock(at)}`;
  const late = now - Date.parse(next.at) > 90 * 60000;
  const nday = ymd(next.at) === ymd(now) ? '' : `${weekday(next.at)} `;
  return late ? `Updated ${day}${clock(at)}. ${nday}${next.label} update not in yet`
    : `Updated ${day}${clock(at)}, next update ${next.label}`;
}
export const LATE = /update not in yet$/;

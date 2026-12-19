// The hourly light refresh on the page (owners, 18 Dec 2026).
//
// Between the three full updates (4:30 am, 12:30 pm and 7:45 pm) a small
// job reads only the measured readings and the Weather Service's warnings,
// every hour from 5:30 am to 6:30 pm, and writes them to data/live.json
// (data/live-<group>.json for another group). It never touches the report,
// the ratings or the forecast. This file is how the page uses it:
//
// - It is used only when it is the light file (format nvr-live/1) of the
//   update the page is showing (base_run is the report's run.id). Anything
//   else, or no file, and the page is exactly as it was without it.
// - Its readings take the place of the report's, station by station, each
//   with its own measured time. Trends (the week and month comparisons)
//   stay the report's and are left out wherever they would sit beside a
//   newer value in one sentence.
// - Its warnings take the place of the report's, unless it could not read
//   them; then the report's are shown, labelled with the update's time.
// - A grade never changes: ratings come only from the full update. When a
//   newer reading would score a factor lower by the same rules code
//   (score.js band), or a warning that was not in the report now covers the
//   place, a plain note says so beside the grade (worksAgainst).
//
// Pure functions only, so the Node tests can check them (tests/live-page.test.mjs).
import { clock, weekday, ymd, mark, alertsInForce, updateLine, LATE } from './when.js';
import { band, scoreAt, contextFrom } from './map/score.js';

export const LIVE_FORMAT = 'nvr-live/1';

// The light file beside a report file: data/latest.json gives
// data/live.json, data/latest-va.json gives data/live-va.json.
export const livePath = reportPath => String(reportPath || 'data/latest.json').replace(/latest(?=[^/]*\.json$)/, 'live');

// Whether a light file belongs to this report. The light file names its
// update in base_run, never in `run`, so the page's no-mixing check
// (map.js partsNote) is untouched by it.
export const liveFits = (live, report) => !!live && typeof live === 'object' && live.format === LIVE_FORMAT
  && !!report?.run?.id && live.base_run === report.run.id;

// Read the light file: always from the network (no-store), and null when it
// is missing, broken or for another update. The page then shows the report
// alone, as before the light refresh. With `timeout` (ms), a file that has
// not come by then counts as missing, so a slow answer never holds up the
// page (the five-minute re-read picks it up later).
export async function loadLive(url, report, fetchImpl = globalThis.fetch, { timeout = 0 } = {}) {
  const read = readLive(url, report, fetchImpl);
  if (!(timeout > 0)) return read;
  let timer;
  const late = new Promise(res => { timer = setTimeout(() => res(null), timeout); });
  try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
}
// How long the first paint waits for the light file before showing the
// report without it.
export const LIVE_WAIT = 2500;
async function readLive(url, report, fetchImpl) {
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res?.ok) return null;
    // A copy saved on the phone is never shown as current (sw.js never
    // saves this file; this is a second guard).
    if (res.headers?.get?.('x-nvr-cached')) return null;
    const live = await res.json();
    return liveFits(live, report) ? live : null;
  } catch { return null; }
}

// "not reporting since Fri 2:12 pm": a failed reading's words, from its own
// last good time only (never invented).
const since = t => (t ? `not reporting since ${ymd(t) === ymd(Date.now()) ? '' : `${weekday(t)} `}${clock(t)}` : 'not reporting');

// The kinds a region's headline lines name, and the line each kind has.
const LINE_OF = { water_temperature: 'water', wind: 'wind', waves: 'waves', salinity: 'salinity', oxygen: 'oxygen', turbidity: 'turbidity' };
const LABEL = { water_temperature: 'Water temperature', wind: 'Wind' };
const firstOk = (stations, kind) => stations.find(s => s.readings?.[kind]?.ok);

// A Conditions card's words when no station in a part has a good reading of
// `kind` and the readings are the light file's: "Not reporting since 12:24
// pm", from the newest last good time among them, as the report's lines say
// (withLive). The update may well have had the reading, so the card never
// says "at this update" for the light check's gap. null when the readings
// are the update's own (the card then says "Not reporting at this update").
export function notReportingLine(stations, kind) {
  const rs = (stations || []).map(s => s.readings?.[kind]).filter(Boolean);
  if (!rs.some(r => r.live)) return null;
  const t = since(rs.map(r => r.last_good).filter(Boolean).sort().at(-1) || null);
  return t[0].toUpperCase() + t.slice(1);
}

// One station with the light file's readings in place of the report's. A
// reading the light file does not have stays the report's. The report's
// week and month comparisons are not carried onto a newer value; its
// hourly series stays (the charts are the report's, and say so).
function station(s, ls) {
  if (!ls?.readings) return s;
  const readings = {};
  for (const [kind, r] of Object.entries(s.readings || {})) {
    const l = ls.readings[kind];
    if (!l) { readings[kind] = r; continue; }
    const { week_ago, month_ago, series, ...own } = l;
    readings[kind] = { ...own, live: true, ...(r?.series ? { series: r.series } : {}) };
  }
  return { ...s, readings };
}

// A river gauge from the light file: keyed by its USGS id, matched to the
// report's gauge by its USGS page (the report's entries carry no id).
function riverFor(v, rivers) {
  if (!v || !rivers) return v;
  for (const [id, l] of Object.entries(rivers)) {
    if (!l) continue;
    const n = String(id).replace(/^USGS-/, '');
    if ((l.link && l.link === v.link) || String(v.link || '').includes(`/monitoring-location/${n}/`)) return { ...l, live: true };
  }
  return v;
}

// The report as the page shows it with a light file: the same object
// everywhere except the readings, rivers and warnings, plus `live` (the
// light file's own times) for the header. The report itself is not
// changed: the ratings are explained from it (map.js `base`).
export function withLive(report, live) {
  if (!report || !liveFits(live, report)) return report;
  const regions = report.regions.map(r => {
    const stations = r.stations.map(s => station(s, live.stations?.[s.id]));
    const lines = { ...r.lines };
    for (const [kind, key] of Object.entries(LINE_OF)) {
      const was = firstOk(r.stations, kind), now = firstOk(stations, kind);
      // The line names the report's value: kept only when the same reading
      // is still the one shown. Otherwise the page builds its own from the
      // station (app.js measuredLine), or says it is not reporting.
      if (was && now && was.id === now.id && was.readings[kind].at === now.readings[kind].at && was.readings[kind].value === now.readings[kind].value) continue;
      if (now) { lines[key] = null; continue; }
      const lg = stations.map(s => s.readings?.[kind]?.last_good).filter(Boolean).sort().at(-1) || null;
      lines[key] = LABEL[kind] ? `${LABEL[kind]}: ${since(lg)}` : null;
    }
    // "3° colder than a week ago" compares the report's value: never beside
    // a newer one (the trend is left out).
    const wa = firstOk(r.stations, 'water_temperature'), wb = firstOk(stations, 'water_temperature');
    if (!(wa && wb && wa.id === wb.id && wa.readings.water_temperature.at === wb.readings.water_temperature.at)) { lines.week = null; lines.month = null; }
    const out = { ...r, stations, lines };
    if (r.river) out.river = riverFor(r.river, live.rivers);
    if (Array.isArray(r.rivers)) out.rivers = r.rivers.map(v => riverFor(v, live.rivers));
    return out;
  });
  const own = Array.isArray(live.alerts);
  return {
    ...report, regions,
    alerts: own ? live.alerts : report.alerts,
    alerts_error: own ? null : report.alerts_error,
    // Warnings shown from the update because the light job could not read
    // them: the update's time labels them (alertsLabel).
    alerts_from: own ? 'live' : 'update',
    live: { slot: live.slot, label: live.label, checked_at: live.checked_at, base_run: live.base_run, alerts_error: own ? null : (live.alerts_error || 'not read') },
  };
}

// The update's time as the page names it: the update's own slot
// ("12:30 pm", run.at), else when the report was written; with its day when
// that is not today.
export function ratedAt(report, now = Date.now()) {
  const at = report?.run?.at || report?.generated_at;
  if (!at) return '';
  return `${ymd(at) === ymd(now) ? '' : `${weekday(at)} `}${clock(at)}`;
}

// The header line. With a light file: "Ratings updated 12:30 pm. Readings
// 2:30 pm." (the readings' slot, with its day when not today). The late
// rule is updateLine's own: an overdue update is still said, after it.
// Without one: updateLine as always.
export function headerLine(report, now = Date.now()) {
  const line = updateLine(report, now);
  const live = report?.live;
  if (!line || !live?.label) return line;
  const day = live.checked_at && ymd(live.checked_at) !== ymd(now) ? `${weekday(live.checked_at)} ` : '';
  const head = `Ratings updated ${ratedAt(report, now)}. Readings ${day}${live.label}.`;
  return LATE.test(line) ? `${head} ${line.slice(line.indexOf('. ') + 2)}` : head;
}

// The words over warnings that come from the update rather than the light
// job (it could not read them): null when the warnings are current.
export function alertsLabel(report) {
  if (report?.alerts_from !== 'update' || !report.alerts) return null;
  return `Warnings as read at the ${ratedAt(report)} update: the ${report.live?.label || 'latest'} check could not read them.`;
}

// Whether newer readings or warnings work against a rating (the note beside
// a grade). The grade itself is never changed.
//
// base: the report the rating was made from; shown: withLive(base, live);
// rs: the place's ratings entry ({ temp: { st, mi }, sal: { st, mi } });
// rules: the species' rules; zone: the place's marine zone (or null);
// t: the time the warnings are checked at.
//
// A reading works against it when the same station the rating used now
// reads a newer value that the same factor function (score.js band) scores
// lower. A warning works against it when it is in force now over the
// place's zone and no warning of the same kind was in force there by the
// report. Returns { items, text } with measured times marked (when.js
// mark), or null when nothing works against it.
//
// seasonal ({ spot, ratings, day }, optional): also the seasonal water rule
// (rules' seasonal_temp: the place's water against the Bay's middle), worked
// out by the same scoring code (score.js scoreAt with contextFrom) from the
// rating's report and from the newer readings; a lower score is a note.
export function worksAgainst({ base, shown, rs, rules, zone = null, t = Date.now(), now = Date.now(), seasonal = null }) {
  if (!base || !shown?.live || !rs || !rules) return null;
  const f = rules.factors || {}, items = [];
  const reading = (rep, ref, kind) => {
    if (!ref) return null;
    for (const g of rep.regions) for (const s of g.stations) if (s.id === ref.st && s.readings?.[kind]?.ok) return { name: s.name, ...s.readings[kind] };
    return null;
  };
  const check = (ref, kind, rule, say) => {
    if (!ref || !rule) return;
    const was = reading(base, ref, kind), is = reading(shown, ref, kind);
    if (!was || !is || !is.live || !(Date.parse(is.at) > Date.parse(was.at))) return;
    if (band(Number(is.value), rule).s < band(Number(was.value), rule).s) items.push(say(is));
  };
  check(rs.temp, 'water_temperature', f.temperature, r => `water now ${Number(r.value).toFixed(1)}°F at ${r.name} (${mark(r.at)})`);
  check(rs.sal, 'salinity', f.salinity, r => `salinity now ${Number(r.value).toFixed(1)} PSU at ${r.name} (${mark(r.at)})`);
  // The seasonal rule: the same reading against the Bay's middle. Said in the
  // water item when that is already there, else as its own.
  if (seasonal?.spot && seasonal.ratings && seasonal.day && f.seasonal_temp && rs.temp) {
    const part = rep => {
      try {
        const c = contextFrom(rep, seasonal.ratings, seasonal.spot, rs, seasonal.day);
        return c.temp ? { c, p: scoreAt(seasonal.spot, rules, c, t).parts.find(x => x.key === 'seasonal_temp') } : null;
      } catch { return null; }
    };
    const was = part(base), is = part(shown);
    if (was?.p && is?.p && is.p.s < was.p.s && (is.c.temp.at !== was.c.temp.at || is.c.bayMid !== was.c.bayMid)) {
      const cool = is.p.season === 'cool';
      const how = is.p.v === 'worse' ? `${cool ? 'colder' : 'warmer'} than most of the Bay` : `no longer ${cool ? 'warmer' : 'cooler'} than most of the Bay`;
      const lead = `water now ${Number(is.c.temp.value).toFixed(1)}°F at ${is.c.temp.name} (${mark(is.c.temp.at)})`;
      const n = items.indexOf(lead);
      if (n >= 0) items[n] = `${lead}, ${how}`;
      else if (is.c.temp.at !== was.c.temp.at) items.unshift(`${lead}, ${how}`);
      // The place's reading is the rating's own; newer readings elsewhere moved the Bay's middle.
      else items.unshift(`water at ${is.c.temp.name} (${Number(is.c.temp.value).toFixed(1)}°F, ${mark(is.c.temp.at)}) now ${how}`);
    }
  }
  if (zone && shown.alerts_from === 'live') {
    const had = new Set((alertsInForce(base.alerts || [], t) || []).filter(a => (a.zones || []).includes(zone)).map(a => a.event));
    for (const a of alertsInForce(shown.alerts || [], Math.max(t, now)) || []) {
      if (!(a.zones || []).includes(zone) || had.has(a.event)) continue;
      had.add(a.event);
      items.push(`${a.event} now in force${a.until ? ` until ${ymd(a.until) === ymd(now) ? '' : `${weekday(a.until)} `}${clock(a.until)}` : ''}`);
    }
  }
  if (!items.length) return null;
  return { items, text: `Since the ${ratedAt(base, now)} rating: ${items.join('; ')}. Grade not changed.` };
}

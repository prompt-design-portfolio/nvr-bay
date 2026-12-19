// The public Bay report page. It only shows what data/latest.json holds:
// each number with its station, time and link. Nothing is worked out here
// except drawing the charts, formatting times in Maryland time, and how long
// ago each reading was measured.
import { TZ, measuredEl, refreshAges, alertsInForce, alertArea, alertUntil, runName, ymd, weekday } from './when.js';
import { livePath, loadLive, withLive, headerLine, alertsLabel, LIVE_WAIT } from './live.js';
import { withTerms, initGlossary } from './glossary.js';
import { loadRegions, groupById, groupOf, firstGroup, groups as allGroups, agencyOf, agencyName, agencyLink, agencyIds, agencyIn } from './regions.js';
const $ = s => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  // The second argument is attributes only when it is a plain object.
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
};
const TIME_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const time = iso => TIME_F.format(new Date(iso)).toLowerCase();
const DAY_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const day = iso => DAY_F.format(new Date(iso));
// An issue time, with its day when it is not today in Maryland.
const issued = iso => `${ymd(iso) === ymd(Date.now()) ? '' : `${weekday(iso)} `}${time(iso)}`;
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const KIND = { water_temperature: 'Water temperature', wind: 'Wind', air_pressure: 'Pressure', salinity: 'Salinity', water_level: 'Water level', waves: 'Waves', oxygen: 'Dissolved oxygen', turbidity: 'Turbidity' };

// `report` is what the page shows: the update's report with the hourly light
// file's readings and warnings in place (live.js withLive) when that file
// is for the same update; `baseReport` is the update's own.
let report, baseReport = null, liveUrl = null, regionId = new URLSearchParams(location.search).get('region') || localStorage.getItem('bay-region') || firstGroup().default_region || 'middle';

function value(kind, r) {
  if (!r?.ok) return h('span.nr', r?.text || 'not reporting');
  const at = [' · ', measuredEl(h, r.at)];
  if (kind === 'wind') return [`${r.dir ? r.dir + ' ' : ''}${r.speed.toFixed(1)} kn${r.gust != null ? `, gusts ${r.gust.toFixed(1)}` : ''}`, ...at, r.converted ? ' (converted from m/s)' : ''];
  if (kind === 'water_temperature') return [`${r.value.toFixed(1)}°F`, ...at, r.converted ? ' (converted from °C)' : ''];
  if (kind === 'air_pressure') return [`${r.value.toFixed(1)} mb`, ...at];
  if (kind === 'salinity') return [...withTerms(h, `${r.value} PSU`), ...at];
  if (kind === 'water_level') return [`${r.value.toFixed(2)} ft above MLLW`, ...at];
  if (kind === 'waves') return [`${r.value.toFixed(1)} ft`, ...at, r.converted ? ' (converted from metres)' : ''];
  if (kind === 'oxygen') return [`${r.value.toFixed(1)} mg/L`, ...at];
  if (kind === 'turbidity') return [`${r.value} FTU`, ...at];
  return String(r.value);
}

// The region's headline readings, from the first station in its list that
// is reporting (the same choice the report's own lines make), each with the
// time it was measured and how long ago. With nothing reporting, the
// report's own "not reporting" line.
const f1 = n => (Math.round(n * 10) / 10).toFixed(1);
const firstOk = (r, kind) => r.stations.find(s => s.readings[kind]?.ok);
function measuredLine(r, kind) {
  const s = firstOk(r, kind), v = s?.readings[kind];
  const fallback = { wind: r.lines.wind, waves: r.lines.waves, salinity: r.lines.salinity, oxygen: r.lines.oxygen, turbidity: r.lines.turbidity, water_temperature: r.lines.water }[kind];
  if (!v) return fallback ? [fallback] : null;
  const at = [', ', measuredEl(h, v.at)];
  if (kind === 'wind') return [`Wind ${v.dir ? v.dir + ' ' : ''}${f1(v.speed)} kn${v.gust != null ? `, gusts ${f1(v.gust)} kn` : ''} at ${s.name}`, ...at, v.converted ? ' (converted from NDBC\'s metric units)' : ''];
  if (kind === 'waves') return [`Waves ${f1(v.value)} ft at ${s.name}`, ...at, v.converted ? ' (converted from metres)' : ''];
  if (kind === 'salinity') return [...withTerms(h, `Salinity ${f1(v.value)} PSU at ${s.name}`), ...at];
  if (kind === 'oxygen') return [`Dissolved oxygen ${f1(v.value)} mg/L at ${s.name}`, ...at];
  if (kind === 'turbidity') return [`Turbidity ${f1(v.value)} FTU at ${s.name}`, ...at];
  return [fallback];
}
// The water level against NOAA's prediction, from this update's own
// reading (red team P37), with its time and age.
function levelLine(td) {
  const v = td?.tide?.vs_prediction;
  if (!v) return null;
  const d = Math.round(v.diff * 10) / 10;
  return [d === 0 ? `Water level as predicted at ${td.name}, ` : `Water level ${Math.abs(d).toFixed(1)} ft ${d > 0 ? 'above' : 'below'} the prediction at ${td.name}, `, measuredEl(h, v.at)];
}
function riverLine(v) {
  if (!v?.ok) return h('span.nr', v.text);
  return [link(v.link, `${v.name}: ${Number(v.value).toLocaleString('en-US', { maximumFractionDigits: 0 })} cubic feet a second`), ', ', measuredEl(h, v.at), v.provisional ? ' (provisional)' : ''];
}
// A part of the Bay's river gauges: every one in `rivers` (a part with
// several rivers), else its one `river`.
export const riversOf = r => (Array.isArray(r?.rivers) && r.rivers.length ? r.rivers.filter(Boolean) : r?.river ? [r.river] : []);
export { measuredLine, levelLine, riverLine };

// A line chart of [iso, value] points, with a tap-to-read readout.
function chart(points, { unit, fmt = v => v.toFixed(1), marks = [], nowIso = null, label }) {
  const W = 340, H = 140, P = { l: 34, r: 8, t: 10, b: 22 };
  const xs = points.map(p => Date.parse(p[0])), ys = points.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.1 || 1;
  const X = t => P.l + (t - x0) / (x1 - x0 || 1) * (W - P.l - P.r);
  const Y = v => H - P.b - (v - (y0 - pad)) / ((y1 + pad) - (y0 - pad)) * (H - P.t - P.b);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'chart'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
  const add = (n, a) => { const e = document.createElementNS(ns, n); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); svg.append(e); return e; };
  for (const v of [y0, y1]) { add('line', { x1: P.l, x2: W - P.r, y1: Y(v), y2: Y(v), stroke: '#2A2A2D', 'stroke-width': 1 }); add('text', { x: 2, y: Y(v) + 4 }).textContent = fmt(v); }
  add('path', { d: points.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(''), fill: 'none', stroke: '#EBB92A', 'stroke-width': 2, 'stroke-linejoin': 'round' });
  for (const m of marks) { add('circle', { cx: X(Date.parse(m.at)), cy: Y(m.v), r: 4, fill: '#FFFFFF', stroke: '#0B0B0C', 'stroke-width': 2 }); add('text', { x: X(Date.parse(m.at)), y: Y(m.v) + (m.top ? -8 : 16), 'text-anchor': 'middle' }).textContent = m.text; }
  if (nowIso) { const nx = X(Date.parse(nowIso)); if (nx >= P.l && nx <= W - P.r) add('line', { x1: nx, x2: nx, y1: P.t, y2: H - P.b, stroke: '#FFFFFF', 'stroke-dasharray': '3 3', 'stroke-width': 1 }); }
  const cross = add('line', { x1: 0, x2: 0, y1: P.t, y2: H - P.b, stroke: '#FFFFFF', 'stroke-width': 1, opacity: 0 });
  const readout = h('div.readout', { 'aria-live': 'polite' });
  const read = ev => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) / r.width * W;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(X(xs[i]) - px) < Math.abs(X(xs[best]) - px)) best = i;
    cross.setAttribute('x1', X(xs[best])); cross.setAttribute('x2', X(xs[best])); cross.setAttribute('opacity', 1);
    readout.textContent = `${day(points[best][0])}, ${time(points[best][0])}: ${fmt(ys[best])}${unit}`;
  };
  svg.addEventListener('pointerdown', read); svg.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'mouse') read(e); });
  return h('div', {}, svg, readout);
}

// Rising or falling right now, worked out on this phone from NOAA's
// predicted highs and lows and the phone's clock: never the state at the time
// the report was built.
function tideNow(td) {
  if (!td?.tide?.events?.length) return null;
  const now = Date.now();
  const next = td.tide.events.find(e => Date.parse(e.at) > now);
  if (!next) return null;
  return h('p.line', h('strong', `${next.type === 'high' ? 'Rising' : 'Falling'} until ${time(next.at)}`), ` (predicted ${next.type} at ${td.name})`);
}

// Warnings still in force now (an ended one is dropped while the page is
// open), each with the area it covers.
export function alertCards(rep = report, now = Date.now()) {
  if (!rep.alerts) return [h('div.alert', 'The Weather Service advisories could not be read at this update. ', link(nwsLink(rep), 'Check weather.gov'), ' before you go.')];
  // The hourly check could not read them: the update's own, labelled with its time.
  const from = alertsLabel(rep), list = alertsInForce(rep.alerts, now);
  return [from && list.length ? h('p.warn-from', from) : null, ...list.map(a => h('div.alert', { role: 'alert' }, h('strong', `${a.event} ${alertUntil(a)}`), h('div', alertArea(a)), h('div.sub', a.headline, ' ', link(a.link, 'Details at weather.gov'))))].filter(Boolean);
}
// Where to read the warnings when they could not be read: the Weather
// Service office for Maryland's water (Sterling), else the first marine
// zone forecast the report names (another group's own office).
export function nwsLink(rep = report) {
  if (!rep?.group || rep.group === 'md') return 'https://www.weather.gov/lwx/';
  return rep.regions?.map(r => r.forecast?.link).find(Boolean) || 'https://www.weather.gov/';
}
function renderAlerts() { $('#alerts').replaceChildren(...alertCards()); }

function renderRegions() {
  const nav = $('#regions'); nav.replaceChildren();
  for (const r of report.regions) nav.append(h('button', { type: 'button', 'aria-pressed': String(r.id === regionId), 'data-region': r.id }, r.name));
  nav.onclick = e => { const b = e.target.closest('[data-region]'); if (!b) return; regionId = b.dataset.region; localStorage.setItem('bay-region', regionId); renderRegions(); renderRegion(); };
}

function renderRegion() {
  const r = report.regions.find(x => x.id === regionId) || report.regions[0];
  $('#region').replaceChildren(...regionCards(r));
}

// The cards for one part of the Bay: today at a glance, the tide chart, water
// temperature over a week and a month, the marine forecast and every station.
// The Hot Map's Report tab shows the same cards.
// The report's own day, "Mon 14 Dec", when it is not today in Maryland: its
// tide times, sunrise and sunset are that day's, and say so, so an old
// report's lines never read as today's (plan 1d).
const DAYNAME_F = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
export const oldDay = (rep, now = Date.now()) => (rep?.day && rep.day !== ymd(now) ? DAYNAME_F.format(new Date(`${rep.day}T12:00:00Z`)).replace(',', '') : null);
export function regionCards(r, rep = report) {
  report = rep;
  const box = { list: [], append(...x) { this.list.push(...x); } };
  const od = oldDay(rep), onDay = od ? `${od}: ` : '';
  const wt = r.stations.find(s => s.readings.water_temperature?.ok);
  const td = r.stations.find(s => s.tide?.ok);
  // Today at a glance.
  box.append(h('section.card', { 'data-glance': '' },
    h('h2', r.name),
    wt ? [h('p.big', `${wt.readings.water_temperature.value.toFixed(1)}°F`), h('p.sub', 'Water at ', link(wt.link, wt.name), ', ', measuredEl(h, wt.readings.water_temperature.at)),
      wt.readings.water_temperature.disagrees ? h('p.diff', wt.readings.water_temperature.disagrees) : null]
      : h('p.line.nr', r.lines.water),
    r.lines.week ? h('p.line', r.lines.week[0].toUpperCase() + r.lines.week.slice(1), r.lines.month ? `; ${r.lines.month}.` : '.') : null,
    tideNow(td), h('p.line', od && /^Tides? at [^:]+:/.test(r.lines.tide || '') ? r.lines.tide.replace(/^(Tides? at [^:]+):/, `$1, ${od}:`) : [onDay, r.lines.tide]), levelLine(td) ? h('p.sub', levelLine(td)) : null,
    r.lines.forecast_wind ? h('p.line', r.lines.forecast_wind, h('span.sub', ` (National Weather Service${r.forecast?.updated ? `, issued ${issued(r.forecast.updated)}` : ''})`)) : null,
    h('p.line', 'Measured: ', measuredLine(r, 'wind')),
    ...['waves', 'salinity', 'oxygen', 'turbidity'].map(k => (measuredLine(r, k)?.[0] ? h('p.line', measuredLine(r, k)) : null)),
    ...riversOf(r).map(v => h('p.line', riverLine(v))),
    h('p.sub', `${onDay}${r.lines.sun}. Moon: ${report.moon.text}.`)));
  // Tide chart.
  if (td?.tide.curve?.length) {
    box.append(h('section.card', h('h2', `Tide ${od || 'today'} · ${td.name}`),
      chart(td.tide.curve, { unit: ' ft', fmt: v => v.toFixed(1), nowIso: new Date().toISOString(), label: `Predicted tide at ${td.name} today`,
        marks: td.tide.events.filter(e => e.at >= td.tide.curve[0][0] && e.at <= td.tide.curve[td.tide.curve.length - 1][0]).map(e => ({ at: e.at, v: e.ft, text: `${e.type === 'high' ? 'H' : 'L'} ${time(e.at)}`, top: e.type === 'high' })) }),
      h('p.sub', 'Predictions from NOAA, in feet above mean lower low water. ', link(td.link, 'Station page'))));
  }
  // Water temperature over a week and a month.
  if (wt?.readings.water_temperature.series?.length) {
    const all = wt.readings.water_temperature.series;
    const weekStart = Date.parse(all[all.length - 1][0]) - 7 * 86400000;
    const holder = h('div');
    const show = span => { holder.replaceChildren(chart(span === 'week' ? all.filter(p => Date.parse(p[0]) >= weekStart) : all, { unit: '°F', label: `Water temperature at ${wt.name}, last ${span}` })); tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.span === span))); };
    const tabs = h('div.chips', {}, h('button', { type: 'button', 'data-span': 'week' }, 'Week'), h('button', { type: 'button', 'data-span': 'month' }, 'Month'));
    tabs.onclick = e => { const b = e.target.closest('[data-span]'); if (b) show(b.dataset.span); };
    box.append(h('section.card', h('h2', `Water temperature · ${wt.name}`), tabs, holder, h('p.sub', 'Hourly readings from NOAA. Tap the chart to read a value.')));
    show('week');
  }
  // Marine forecast, in the Weather Service's own words.
  box.append(h('section.card.forecast', h('h2', 'Marine forecast'),
    r.forecast.ok ? [...r.forecast.periods.map(p => h('p', h('strong', `${p.name}: `), p.text)), h('p.sub', `National Weather Service, zone ${r.forecast.zone}, issued ${day(r.forecast.updated)} ${time(r.forecast.updated)}. `, link(r.forecast.link, 'Full forecast'))]
      : [h('p.nr', `The forecast could not be read (${r.forecast.why}). `), link(r.forecast.link, 'Read it at weather.gov')]));
  // Every station.
  box.append(h('section.card', h('h2', 'Every station'),
    ...r.stations.map(s => h('details', h('summary', s.name),
      h('div', ...Object.entries(s.readings).map(([k, v]) => h('div.row', h('span.k', KIND[k] || k), h('span.v', value(k, v), v.disagrees ? h('div.diff', v.disagrees) : null))),
        s.tide ? h('div.row', h('span.k', 'Tide'), h('span.v', s.tide.ok ? s.tide.events.map(e => `${e.type === 'high' ? 'High' : 'Low'} ${od || ymd(e.at) !== rep.day ? `${day(e.at)} ` : ''}${time(e.at)} (${e.ft.toFixed(1)} ft)`).join(' · ') : h('span.nr', 'no prediction'))) : null,
        h('p.sub', link(s.link, s.source === 'coops' ? 'NOAA station page' : 'NOAA buoy page')))))));
  return box.list;
}

let mapIndex = null;
function renderSeason() { $('#season').replaceChildren(...seasonParts(report, seasonByDay(report, mapIndex))); }
// The one striped bass wording (src/season.mjs seasonFor), with its link to
// Maryland DNR. The Report and the Hot Map's spot cards both use this, from
// the same update's calendar, so they always say the same (red team P35).
// When no rule is entered the wording itself is the link to DNR's rules.
const DNR_RULES = 'Maryland DNR\u2019s current rules';
// Reports from before 15 Dec 2026 said "check Maryland DNR for current
// rules"; they are shown in the one wording too.
const OLD_UNKNOWN = /check Maryland DNR for current rules/;
//
// Any other agency's line (PRFC, VMRC: src/season.mjs linesFor) links its
// own words the same way: "check VMRC’s current rules", "open season under
// PRFC rules". Maryland DNR's open and closed lines keep their link after
// the line, as always.
const OTHER_WORDS = /check (.+?)\u2019s current rules|under (.+?) rules/;
export function seasonLine(line, href, prefix = '') {
  if (!line) return null;
  line = line.replace(OLD_UNKNOWN, `check ${DNR_RULES}`);
  if (!href) return h('p.line', prefix, line);
  const k = line.indexOf(DNR_RULES);
  if (k >= 0) return h('p.line', prefix, line.slice(0, k), link(href, DNR_RULES), line.slice(k + DNR_RULES.length));
  const m = OTHER_WORDS.exec(line);
  if (m && (m[1] || m[2]) !== 'Maryland DNR') {
    const words = m[0].replace(/^check /, '');
    const j = line.indexOf(words);
    return h('p.line', prefix, line.slice(0, j), link(href, words), line.slice(j + words.length));
  }
  return h('p.line', prefix, line, ' ', link(href, linkLabel(line, href)));
}
// The words of a season link with no agency's words to carry it: the
// agency the line names, else the one whose site the link is on. Never
// "Maryland DNR" for another agency's link.
function linkLabel(line, href) {
  const named = agencyIn(line);
  if (named) return agencyName(named);
  let host = '';
  try { host = new URL(href).hostname; } catch { /* not a full address */ }
  const site = u => { try { return new URL(u).hostname; } catch { return null; } };
  const own = agencyIds().find(id => site(agencyLink(id)) === host);
  if (own) return agencyName(own);
  return /(^|\.)maryland\.gov$/.test(host) ? 'Maryland DNR' : 'current rules';
}
// The update's striped bass lines by day, from the Hot Map's ratings index
// (`season`, written with the ratings from the same calendar), when the index
// is from the same update as the report; otherwise null and the report's own
// lines (its day only) are used. The spot cards read the same lines.
export function seasonByDay(rep, index) {
  const s = index?.season;
  if (!s || !rep) return null;
  const same = rep.run?.id ? index.run?.id === rep.run.id : index.day === rep.day;
  return same ? s : null;
}
const DAYNAME = d => DAYNAME_F.format(new Date(`${d}T12:00:00Z`)).replace(',', '');
export function seasonParts(rep = report, byDay = null) {
  report = rep;
  const s = { list: [], append(...x) { this.list.push(...x); } };
  const fix = l => l.replace(OLD_UNKNOWN, `check ${DNR_RULES}`);
  // One row per part of the Bay for each day; the same rows on every day
  // are shown once, without a day.
  const days = byDay ? Object.keys(byDay).filter(d => d >= report.day).sort() : [report.day];
  const per = days.map(d => ({ d, rows: report.regions.map(r => { const g = byDay ? byDay[d]?.[r.id] : r.season; return g?.line ? { name: r.name, line: fix(g.line), link: g.link || '' } : null; }).filter(Boolean) })).filter(x => x.rows.length);
  const key = rows => rows.map(r => `${r.name}\n${r.line}\n${r.link}`).join('|');
  const same = per.every(x => key(x.rows) === key(per[0].rows));
  s.append(h('h2', 'Striped bass'));
  for (const { d, rows } of same ? per.slice(0, 1) : per) {
    const pre = same ? '' : `${DAYNAME(d)}: `;
    if (new Set(rows.map(r => `${r.line}\n${r.link}`)).size === 1) s.append(seasonLine(rows[0].line, rows[0].link, pre));
    else for (const r of rows) s.append(seasonLine(r.line, r.link, `${pre}${r.name}: `));
  }
  const L = report.links;
  const month = Number(report.day.slice(5, 7));
  // Maryland DNR's links where a part of the Bay follows Maryland DNR;
  // each other agency's own rules page for its parts (plan section 3).
  const ags = agenciesOf(report);
  if (ags.includes('md-dnr')) s.append(h('p.sub', 'From Maryland DNR: ', link(L.dnr_regulations, 'current rules'), ' · ', link(L.dnr_catch_and_release, 'catch and release'),
    month >= 5 && month <= 9 ? [' · ', link(L.dnr_advisory, 'striped bass advisory'), ' · ', link(L.dnr_habitat, 'habitat conditions')] : null,
    ' · ', link(L.dnr_fishing_report, 'DNR fishing report'), ' · ', link(L.dnr_click_before_you_cast, 'Click Before You Cast')));
  for (const a of ags.filter(x => x !== 'md-dnr')) {
    const href = agencyLink(a) || L?.agencies?.[a];
    if (href && agencyName(a)) s.append(h('p.sub', `From ${agencyName(a)}: `, link(href, 'current rules')));
  }
  return s.list;
}

// Maryland DNR's own fishing report, near the top of the Report (red team
// P23). It is DNR's report, labelled as theirs; NVR writes no fishing report
// of its own and never retells one.
export function dnrReportCard(rep = report) {
  const href = rep?.links?.dnr_fishing_report;
  if (!href || !agenciesOf(rep).includes('md-dnr')) return null;
  return h('section.card.dnr', { 'data-dnr-report': '' }, h('h2', 'Fishing report'),
    h('p', h('a.btn-line', { href, target: '_blank', rel: 'noopener' }, 'Maryland DNR\u2019s fishing report \u203a')),
    h('p.sub', 'Written by Maryland DNR, on their site. NVR does not write fishing reports: this Report is measurements, predictions and forecasts.'));
}

// Water quality from Maryland DNR: links only. Eyes on the Bay's data-use
// policy does not allow passing its numbers on without DNR's written permission.
function renderWater() { const w = $('#water'); if (w) w.replaceChildren(...waterParts()); }
export function waterParts(rep = report) {
  report = rep;
  const L = report.links;
  const off = (report.optional_buoys || []).filter(b => !b.reporting.length).map(b => b.name);
  // Eyes on the Bay is Maryland DNR's, for Maryland's water only.
  const md = agenciesOf(report).includes('md-dnr');
  return [h('h2', 'Water quality'),
    // From the stations too: with the hourly light file a newer reading
    // leaves the region's line empty (live.js withLive) while it still reports.
    report.regions.some(r => r.lines.oxygen || r.lines.turbidity || r.stations.some(s => s.readings?.oxygen?.ok || s.readings?.turbidity?.ok)) ? null : h('p.line', 'Dissolved oxygen and clarity: no NOAA buoy is reporting them right now.'),
    off.length ? h('p.sub', `Not reporting (several buoys are taken out for winter): ${off.join(', ')}.`) : null,
    md ? h('p.sub', 'From Maryland DNR: ', link(L.eotb_gauges, 'Eyes on the Bay real-time data gauges'), ' · ', link(L.eotb_satellite, 'Eyes on the Bay Satellite Maps'), '. Maryland DNR, eyesonthebay.net.') : null].filter(Boolean);
}
// The agencies whose rules a report's parts of the Bay follow, in order.
// A report without a group is Maryland's.
export function agenciesOf(rep = report) {
  return [...new Set((rep?.regions || []).map(r => agencyOf(r.id) || ((rep?.group || 'md') === 'md' ? 'md-dnr' : null)).filter(Boolean))];
}
export { chart, value, time, day, KIND };

// "Mon 14 Dec · Updated 7:45 pm, next update 4:30 am".
// With the hourly readings in: "Mon 14 Dec · Ratings updated 12:30 pm.
// Readings 2:30 pm." (live.js headerLine).
export const reportWhen = (rep = report, now = Date.now()) => `${rep.title.replace('Chesapeake Bay report, ', '')} · ${headerLine(rep, now)}`;
export { runName };
// Which group's report this page shows: ?group=<id>, or the group of
// ?region=<id>, else the first listed (Maryland's). Without
// data/regions.json, Maryland's as always.
let group = null, regionsP = null;
async function load() {
  try {
    const fixed = document.body.dataset.report;
    if (!fixed) {
      // Maryland's report opens at once (its list is built in); the file
      // only adds the other groups. A link naming another group waits for it.
      const qs = new URLSearchParams(location.search);
      regionsP = loadRegions('data/regions.json');
      if ((qs.get('group') && !groupById(qs.get('group'))) || (qs.get('region') && !groupOf(qs.get('region')))) await regionsP;
      group = groupById(qs.get('group')) || groupById(groupOf(qs.get('region'))) || firstGroup();
      if (group.id !== firstGroup().id && groupOf(regionId) !== group.id) regionId = group.default_region || group.regions[0].id;
      if (groupOf(regionId) && groupOf(regionId) !== group.id) regionId = group.default_region || group.regions[0].id;
    }
    const url = fixed || group.files.report || 'data/latest.json';
    // The hourly light file is asked for at the same time, always fresh;
    // it is used only when it is for this same update (live.js).
    liveUrl = livePath(url);
    const liveP = fetch(liveUrl, { cache: 'no-store' }).catch(() => null);
    const res = await fetch(url, { cache: 'no-store' });
    baseReport = await res.json();
    // A slow light file does not hold up the report: after LIVE_WAIT it is
    // shown without it, and the five-minute re-read adds it.
    report = withLive(baseReport, await loadLive(liveUrl, baseReport, () => liveP, { timeout: LIVE_WAIT }));
    // The striped bass lines by day, the same the Hot Map's spot cards show.
    if (!fixed) mapIndex = await fetch(`${group.files.ratings || 'map/ratings'}/index.json`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  } catch {
    $('#when').textContent = 'The report could not be loaded. Try again in a moment.';
    return;
  }
  showReport(report);
  regionsP?.then(() => { if (report) renderGroups(); });
  // While the page stays open: ages every minute; warnings that have ended
  // and the update line every five minutes.
  setInterval(() => refreshAges(), 60000);
  // The hourly light file is read again then too: a newer one replaces the
  // readings and warnings shown (the update's own report stays the base).
  setInterval(async () => {
    const live = await loadLive(liveUrl, baseReport, undefined, { timeout: 60000 });
    if (live && live.checked_at !== report.live?.checked_at) { keepPlace(document, () => showReport(withLive(baseReport, live))); return; }
    $('#when').textContent = reportWhen(); renderAlerts();
  }, 300000);
}
// The Hot Map page shows this report under the map and loads it itself, so
// it can share the copy it already has.
if (document.body.dataset.reportManual == null) load();
// With more than one group listed: a link to each group's report, and the
// report's own title (Virginia's report is "Virginia Chesapeake report").
function renderGroups() {
  const t = String(report.title || '').split(',')[0];
  const h1 = document.querySelector('header h1');
  if (h1 && t && report.group && report.group !== 'md') { h1.textContent = t; document.title = `${t} · NVR Baits`; }
  const nav = $('#groups'); if (!nav) return;
  const gs = allGroups();
  nav.hidden = gs.length < 2;
  nav.replaceChildren(...(gs.length < 2 ? [] : gs.map(g => h('a', { href: `?group=${encodeURIComponent(g.id)}`, 'aria-current': g.id === (report.group || 'md') ? 'page' : null }, g.name))));
}
// Re-draw without losing the reader's place: the sections they had open
// (each <details>, known by its data-* key or its summary's words) stay open
// and the page stays where it was scrolled to (`scroller`, else the window).
const detailsKey = d => { const k = Object.entries(d.dataset || {}).map(([a, b]) => `${a}=${b}`).join('&'); return k || d.querySelector(':scope > summary')?.textContent || ''; };
export function keepPlace(root, draw, scroller = null) {
  const open = new Set([...root.querySelectorAll('details')].map(d => `${d.open ? 1 : 0}|${detailsKey(d)}`));
  const y = scroller ? scroller.scrollTop : globalThis.scrollY;
  draw();
  for (const d of root.querySelectorAll('details')) {
    const k = detailsKey(d);
    if (open.has(`1|${k}`)) d.open = true; else if (open.has(`0|${k}`)) d.open = false;
  }
  if (scroller) scroller.scrollTop = y; else if (Math.abs(globalThis.scrollY - y) > 1) globalThis.scrollTo(0, y);
}
export function showReport(r) {
  report = r;
  initGlossary(h);
  $('#when').textContent = reportWhen();
  $('#credits').textContent = report.credits;
  renderGroups();
  if (!report.regions.some(x => x.id === regionId)) regionId = report.regions[0].id;
  renderAlerts(); renderRegions(); renderRegion(); renderSeason(); renderWater();
  const d = $('#dnr'), card = dnrReportCard(report); if (d && card) d.replaceWith(card);
}

// Reading what each source sent. A parser returns the source's own number
// and time, or an error saying why there is none. It never fills a gap.
import { fromCoops } from './time.mjs';

const json = raw => {
  if (!raw) return { error: 'not fetched' };
  if (raw.status !== 200) return { error: raw.error || `answered ${raw.status}` };
  try { return { data: JSON.parse(raw.body) }; } catch { return { error: 'answer was not readable' }; }
};

// CO-OPS flags: "f" is "max,min,rate of change" (and more for some
// products); a 1 means NOAA's own check marked the value as suspect.
// For water level the flags are O,F,R,L, and O is a count of one-second
// samples outside NOAA's 3-sigma band, not a pass or fail: a 1 there is routine.
// The water level is suspect only when F (flat), R (rate of change) or L
// (limits) is set.
const flagged = (f, product) => {
  if (typeof f !== 'string') return false;
  const p = f.split(',');
  return (product === 'water_level' ? p.slice(1) : p).some(x => x === '1');
};

export function coopsLatest(raw, product) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (data.error) return { error: `NOAA: ${data.error.message || 'no data'}` };
  // "date=latest" normally answers one row, but on 14 Dec 2026 NOAA sent
  // Cambridge's last three days (720 rows, oldest first) for it. The latest
  // reading is the row with the newest time, wherever it sits.
  const rows = data.data || [];
  const row = rows.reduce((a, r) => (!a || (r?.t && r.t > a.t) ? r : a), null);
  if (!row) return { error: 'no reading' };
  const at = fromCoops(row.t);
  if (product === 'wind') {
    const speed = row.s === '' ? null : Number(row.s), gust = row.g === '' ? null : Number(row.g);
    if (speed === null || Number.isNaN(speed)) return { error: 'no reading' };
    return { at, speed, gust: Number.isNaN(gust) ? null : gust, dir: row.dr || null, deg: row.d === '' ? null : Number(row.d), unit: 'kn', flagged: flagged(row.f) };
  }
  if (product === 'salinity') {
    if (row.s === '' || row.s == null) return { error: 'no reading' };
    return { at, value: Number(row.s), unit: 'PSU' };
  }
  if (row.v === '' || row.v == null) return { error: 'no reading' };
  const unit = { water_temperature: '°F', air_pressure: 'mb', water_level: 'ft' }[product];
  return { at, value: Number(row.v), unit, flagged: flagged(row.f, product) };
}

// Hourly water temperature over the last month: [{ at, value }].
export function coopsSeries(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (data.error) return { error: `NOAA: ${data.error.message || 'no data'}` };
  const rows = (data.data || []).filter(r => r.v !== '' && r.v != null && !flagged(r.f));
  return { points: rows.map(r => ({ at: fromCoops(r.t), value: Number(r.v) })) };
}

export function coopsHilo(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (data.error) return { error: `NOAA: ${data.error.message || 'no predictions'}` };
  const p = (data.predictions || []).map(r => ({ at: fromCoops(r.t), ft: Number(r.v), type: r.type === 'H' ? 'high' : 'low' }));
  return p.length ? { events: p } : { error: 'no predictions' };
}

export function coopsCurve(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (data.error) return { error: `NOAA: ${data.error.message || 'no predictions'}` };
  const p = (data.predictions || []).map(r => ({ at: fromCoops(r.t), ft: Number(r.v) }));
  return p.length ? { points: p } : { error: 'no predictions' };
}

// NDBC realtime2: two header lines, then rows, newest first. "MM" is missing.
// Units as NDBC gives them: wind m/s, pressure hPa, water temperature °C.
// For each column, the newest row that has a value, with that row's own
// time (wave and ocean readings are less frequent than wind). Rows older
// than a day are not looked at; the freshness check judges the rest.
function ndbcTable(raw, cols) {
  if (!raw) return { error: 'not fetched' };
  if (raw.status !== 200) return { error: raw.error || `answered ${raw.status}` };
  const lines = raw.body.split('\n').filter(Boolean);
  if (lines.length < 3) return { error: 'no reading' };
  const head = lines[0].replace(/^#/, '').trim().split(/\s+/);
  const rows = lines.slice(2, 2 + 24 * 6).map(l => l.trim().split(/\s+/));
  const idx = k => head.indexOf(k);
  const timeOf = row => new Date(Date.UTC(+row[idx('YY')], +row[idx('MM')] - 1, +row[idx('DD')], +row[idx('hh')], +row[idx('mm')]));
  const first = timeOf(rows[0]);
  if (Number.isNaN(first.getTime())) return { error: 'answer was not readable' };
  const out = { at: first };
  for (const [name, k] of Object.entries(cols)) {
    const i = idx(k);
    const row = i < 0 ? null : rows.find(r => r[i] != null && r[i] !== 'MM');
    out[name] = row ? { value: Number(row[i]), at: timeOf(row) } : null;
  }
  return out;
}

// Every row of the last day, newest first, each column as NDBC gave it (a
// number, or null for "MM"). For the Hot Map's 24-hour buoy graphs.
export function ndbcRows(raw, cols) {
  if (!raw) return { error: 'not fetched' };
  if (raw.status !== 200) return { error: raw.error || `answered ${raw.status}` };
  const lines = raw.body.split('\n').filter(Boolean);
  if (lines.length < 3) return { error: 'no reading' };
  const head = lines[0].replace(/^#/, '').trim().split(/\s+/);
  const idx = k => head.indexOf(k);
  const rows = [];
  for (const l of lines.slice(2)) {
    const r = l.trim().split(/\s+/);
    const at = new Date(Date.UTC(+r[idx('YY')], +r[idx('MM')] - 1, +r[idx('DD')], +r[idx('hh')], +r[idx('mm')]));
    if (Number.isNaN(at.getTime())) continue;
    if (rows.length && rows[0].at - at > 24 * 3600000) break;
    const row = { at };
    for (const [name, k] of Object.entries(cols)) { const v = idx(k) < 0 ? 'MM' : r[idx(k)]; row[name] = v == null || v === 'MM' ? null : Number(v); }
    rows.push(row);
  }
  return rows.length ? { rows } : { error: 'no reading' };
}

export const ndbcLatest = raw => ndbcTable(raw, { wspd: 'WSPD', gst: 'GST', wdir: 'WDIR', pres: 'PRES', wtmp: 'WTMP', wvht: 'WVHT' });
export const ndbcOcean = raw => ndbcTable(raw, { sal: 'SAL', o2: 'O2PPM', turb: 'TURB' });
// The .ocean file's water temperature (°C), for a station with no .txt file.
export const ndbcOceanTemp = raw => ndbcTable(raw, { otmp: 'OTMP' });

export function usgsLatest(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  const f = data.features?.[0]?.properties;
  if (!f || f.value == null || f.value === '') return { error: 'no reading' };
  return { at: new Date(f.time), value: Number(f.value), unit: f.unit_of_measure === 'ft^3/s' ? 'cfs' : f.unit_of_measure, provisional: f.approval_status === 'Provisional' };
}

export function nwsForecast(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  const p = data.properties;
  if (!p?.periods?.length) return { error: 'no forecast' };
  return { updated: new Date(p.updated), periods: p.periods.slice(0, 3).map(x => ({ name: x.name, text: x.detailedForecast })) };
}

// Active alerts, in the Weather Service's own words, with the area words the
// Weather Service itself gives (areaDesc) and its zone ids. `ends` is when
// the event ends; `expires` is only when this issue of the message expires
// (on 14 Dec 2026 a Small Craft Advisory expired 5:30 am but ended 6 pm), so
// an alert is over at `ends`, or at `expires` when the Weather Service gives
// no end. Exact repeats (same event, same end, same area, same message
// type) are one alert. The message type ('Alert', 'Update' or 'Cancel')
// and the ids of the messages it replaces or cancels (refs) are kept, so
// the page never shows a cancelled warning as in force (when.js
// alertsInForce).
export function nwsAlerts(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (!Array.isArray(data.features)) return { error: 'answer was not readable' };
  const out = [];
  for (const p of data.features.map(f => f.properties)) {
    const a = {
      id: p.id, event: p.event, headline: p.headline || p.event, severity: p.severity,
      area: p.areaDesc || null,
      zones: (p.affectedZones || []).map(z => z.split('/').pop()),
      ends: p.ends || null, expires: p.expires || null, until: p.ends || p.expires || null, sent: p.sent,
      messageType: p.messageType || null, refs: (p.references || []).map(r => r.identifier).filter(Boolean),
    };
    const same = out.find(o => o.event === a.event && o.until === a.until && o.area === a.area && o.messageType === a.messageType);
    if (same) { same.ids.push(a.id); for (const z of a.zones) if (!same.zones.includes(z)) same.zones.push(z); for (const r of a.refs) if (!same.refs.includes(r)) same.refs.push(r); continue; }
    out.push({ ...a, ids: [a.id] });
  }
  return { alerts: out };
}

// Whether an alert is over at `now` (its end, or its expiry when it has no end).
export const alertOver = (a, now) => a.until != null && new Date(a.until) <= now;

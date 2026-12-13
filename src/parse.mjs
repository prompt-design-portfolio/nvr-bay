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
const flagged = f => typeof f === 'string' && f.split(',').some(x => x === '1');

export function coopsLatest(raw, product) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (data.error) return { error: `NOAA: ${data.error.message || 'no data'}` };
  const row = data.data?.[0];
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
  return { at, value: Number(row.v), unit, flagged: flagged(row.f) };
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
export function ndbcLatest(raw) {
  if (!raw) return { error: 'not fetched' };
  if (raw.status !== 200) return { error: raw.error || `answered ${raw.status}` };
  const lines = raw.body.split('\n').filter(Boolean);
  if (lines.length < 3) return { error: 'no reading' };
  const head = lines[0].replace(/^#/, '').trim().split(/\s+/);
  const row = lines[2].trim().split(/\s+/);
  const col = k => { const i = head.indexOf(k); const v = row[i]; return i < 0 || v === 'MM' || v == null ? null : Number(v); };
  const at = new Date(Date.UTC(col('YY'), col('MM') - 1, col('DD'), col('hh'), col('mm')));
  if (Number.isNaN(at.getTime())) return { error: 'answer was not readable' };
  return { at, wspd: col('WSPD'), gst: col('GST'), wdir: col('WDIR'), pres: col('PRES'), wtmp: col('WTMP') };
}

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

// Active alerts, in the Weather Service's own words.
export function nwsAlerts(raw) {
  const { data, error } = json(raw);
  if (error) return { error };
  if (!Array.isArray(data.features)) return { error: 'answer was not readable' };
  return { alerts: data.features.map(f => f.properties).map(p => ({
    id: p.id, event: p.event, headline: p.headline || p.event, severity: p.severity,
    zones: (p.affectedZones || []).map(z => z.split('/').pop()),
    ends: p.ends || p.expires || null, sent: p.sent,
  })) };
}

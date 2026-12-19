// Fetching. Each request is recorded as it came back (address, status,
// time, the exact text), so the day's archive holds what the sources said
// and the tests can replay it. Nothing here reads or changes a number.
import { coopsTime, mdDate, mdMidnight } from './time.mjs';

export const USER_AGENT = 'NVR-Bay-Report (https://github.com/prompt-design-portfolio/nvr-bay)';
const COOPS = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const APP = 'nvr_bay_report';

// The list of requests for a run, as { key, url }. Keys name what each is.
export function plan(config, now) {
  const reqs = [];
  // A station listed in two regions is fetched once.
  const add = (key, url) => { if (!reqs.some(r => r.key === key)) reqs.push({ key, url }); };
  const monthAgo = new Date(now.getTime() - 31 * 86400000);
  // Tide predictions for the whole Maryland day, and the high and low
  // times through tomorrow so "until" always has a next tide.
  const dayStart = mdMidnight(mdDate(now));
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600000);
  const hiloEnd = new Date(dayStart.getTime() + 48 * 3600000);
  const co = (station, q) => `${COOPS}?station=${station}&units=english&time_zone=gmt&format=json&application=${APP}&${q}`;
  for (const r of config.regions) {
    for (const s of r.stations) {
      if (s.source === 'coops') {
        for (const p of s.products) {
          if (p === 'water_level') add(`coops:${s.id}:water_level`, co(s.id, 'product=water_level&datum=MLLW&date=latest'));
          else add(`coops:${s.id}:${p}`, co(s.id, `product=${p}&date=latest`));
        }
        if (s.products.includes('water_temperature'))
          add(`coops:${s.id}:water_temperature_month`, co(s.id, `product=water_temperature&interval=h&begin_date=${encodeURIComponent(coopsTime(monthAgo))}&end_date=${encodeURIComponent(coopsTime(now))}`));
        if (s.tide) {
          add(`coops:${s.id}:hilo`, co(s.id, `product=predictions&datum=MLLW&interval=hilo&begin_date=${encodeURIComponent(coopsTime(dayStart))}&end_date=${encodeURIComponent(coopsTime(hiloEnd))}`));
          add(`coops:${s.id}:curve`, co(s.id, `product=predictions&datum=MLLW&interval=6&begin_date=${encodeURIComponent(coopsTime(dayStart))}&end_date=${encodeURIComponent(coopsTime(dayEnd))}`));
        }
      } else if (s.source === 'ndbc') {
        // no_txt: NDBC publishes only the .ocean file for this station.
        if (!s.no_txt) add(`ndbc:${s.id}`, `https://www.ndbc.noaa.gov/data/realtime2/${s.id}.txt`);
        if (s.ocean) add(`ndbc-ocean:${s.id}`, `https://www.ndbc.noaa.gov/data/realtime2/${s.id}.ocean`);
      }
    }
    // One river gauge (`river`) or several (`rivers`).
    for (const rv of r.rivers || (r.river ? [r.river] : [])) add(`usgs:${rv.id}`, `https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items?monitoring_location_id=${rv.id}&parameter_code=00060&f=json`);
    add(`nws:forecast:${r.forecast_zone}`, `https://api.weather.gov/zones/forecast/${r.forecast_zone}/forecast`);
  }
  const zones = config.regions.flatMap(r => r.zones);
  add('nws:alerts', `https://api.weather.gov/alerts/active?zone=${zones.join(',')}`);
  return reqs;
}

// Fetch one request: up to three tries, 20 seconds each. An optional
// `deadline` (an AbortSignal, used by the light refresh) ends it at once:
// no new try and no wait between tries once it has passed.
export async function fetchOne({ key, url }, { tries = 3, timeoutMs = 20000, fetchImpl = fetch, deadline = null } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (deadline?.aborted) return last || { key, url, status: 0, fetched_at: new Date().toISOString(), error: 'not fetched within the time limit' };
    const at = new Date().toISOString();
    try {
      const res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: url.includes('weather.gov') ? 'application/geo+json' : '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
      const body = await res.text();
      last = { key, url, status: res.status, fetched_at: at, body };
      if (res.ok) return last;
    } catch (e) {
      last = { key, url, status: 0, fetched_at: at, error: e.name === 'TimeoutError' ? 'timed out' : String(e.message || e) };
    }
    if (i < tries - 1 && !deadline?.aborted) await new Promise(r => {
      const t = setTimeout(done, 3000 * (i + 1));
      function done() { clearTimeout(t); deadline?.removeEventListener('abort', done); r(); }
      deadline?.addEventListener('abort', done, { once: true });
    });
  }
  return last;
}

export async function fetchAll(reqs, opts = {}) {
  const out = {};
  // A few at a time, to be polite to the sources.
  for (let i = 0; i < reqs.length; i += 4) {
    const got = await Promise.all(reqs.slice(i, i + 4).map(r => fetchOne(r, opts)));
    for (const g of got) out[g.key] = g;
  }
  return out;
}

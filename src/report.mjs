// Builds the day's report from what the sources sent. A pure function: the
// same raw answers always give the same report, so the tests replay real
// recorded answers. Nothing is estimated, averaged across stations or carried
// forward: a value that is missing, stale, out of range or flagged by its
// source is shown as "not reporting", with the time of the last good reading
// where one is known.
import * as P from './parse.mjs';
import * as W from './words.mjs';
import { seasonFor, calendarAge, calendarAgeByAgency, autoReadFlag, agencyLink, AGENCIES, DEFAULT_AGENCY } from './season.mjs';
import { sunTimes, moon } from './sun.mjs';
import { mdDate, mdStamp, fmtDay } from './time.mjs';

const KN = 1.943844; // knots in one metre a second
const FT = 3.280840; // feet in one metre
const cToF = c => c * 9 / 5 + 32;

const coopsPage = id => `https://tidesandcurrents.noaa.gov/stationhome.html?id=${id}`;
const ndbcPage = id => `https://www.ndbc.noaa.gov/station_page.php?station=${id.toLowerCase()}`;
const usgsPage = id => `https://waterdata.usgs.gov/monitoring-location/${id.replace('USGS-', '')}/`;
export const zonePage = z => `https://forecast.weather.gov/shmrn.php?mz=${z.toLowerCase()}`;

// Check one value: fresh, in range, not flagged by its source.
export function judge(v, { kind, now, config, lastGood }) {
  if (!v || v.error) return { ok: false, why: v?.error || 'no reading', last_good: lastGood || null };
  const limit = config.fresh_minutes[kind];
  const age = (now - v.at) / 60000;
  if (age > limit) return { ok: false, why: `last reading ${Math.round(age / 60)} hours old`, last_good: v.at.toISOString() };
  if (age < -15) return { ok: false, why: 'reading is dated in the future', last_good: lastGood || null };
  if (v.flagged) return { ok: false, why: 'marked as suspect by the source', last_good: lastGood || null };
  const range = config.ranges[kind === 'wind' ? 'wind_speed' : kind];
  const val = kind === 'wind' ? v.speed : v.value;
  if (range && (val < range[0] || val > range[1])) return { ok: false, why: `${val} is outside the believable range`, last_good: lastGood || null };
  if (kind === 'wind' && v.gust != null && (v.gust < config.ranges.wind_gust[0] || v.gust > config.ranges.wind_gust[1])) return { ok: false, why: 'gust outside the believable range', last_good: lastGood || null };
  return { ok: true };
}

// The station's readings, as each source gave them.
export function stationReadings(s, raw) {
  const out = {};
  if (s.source === 'coops') {
    for (const p of s.products) out[p] = P.coopsLatest(raw[`coops:${s.id}:${p}`], p);
    return out;
  }
  if (s.source === 'ndbc' && s.no_txt) {
    // A station NDBC publishes only an .ocean file for (a reserve's water
    // quality station, such as Taskinas Creek): its water temperature is
    // that file's OTMP column, in °C as NDBC gives it.
    const o = P.ndbcOcean(raw[`ndbc-ocean:${s.id}`]), t = P.ndbcOceanTemp(raw[`ndbc-ocean:${s.id}`]);
    const put = (kind, c, unit, conv = v => v, extra = {}) => { if (s.products.includes(kind)) out[kind] = o.error ? { error: o.error } : !c ? { error: 'no reading' } : { at: c.at, value: conv(c.value), unit, ...extra }; };
    put('water_temperature', t.error ? null : t.otmp, '°F', cToF, { converted: true });
    put('salinity', o.sal, 'PSU'); put('oxygen', o.o2, 'mg/L'); put('turbidity', o.turb, 'FTU');
    return out;
  }
  if (s.source === 'ndbc') {
    const n = P.ndbcLatest(raw[`ndbc:${s.id}`]);
    if (n.error) { for (const p of s.products) out[p] = { error: n.error }; return out; }
    const conv = { converted: true };
    // Gust and direction only when they come from the same reading as the speed.
    const same = c => c && n.wspd && c.at.getTime() === n.wspd.at.getTime() ? c.value : null;
    if (s.products.includes('wind')) out.wind = !n.wspd ? { error: 'no reading' } : { at: n.wspd.at, speed: n.wspd.value * KN, gust: same(n.gst) == null ? null : same(n.gst) * KN, dir: same(n.wdir) == null ? null : compass(same(n.wdir)), deg: same(n.wdir), unit: 'kn', ...conv };
    if (s.products.includes('air_pressure')) out.air_pressure = !n.pres ? { error: 'no reading' } : { at: n.pres.at, value: n.pres.value, unit: 'mb' };
    if (s.products.includes('water_temperature')) out.water_temperature = !n.wtmp ? { error: 'no reading' } : { at: n.wtmp.at, value: cToF(n.wtmp.value), unit: '°F', ...conv };
    if (s.products.includes('waves')) out.waves = !n.wvht ? { error: 'no reading' } : { at: n.wvht.at, value: n.wvht.value * FT, unit: 'ft', ...conv };
    if (s.ocean) {
      const o = P.ndbcOcean(raw[`ndbc-ocean:${s.id}`]);
      const put = (kind, c, unit) => { if (s.products.includes(kind)) out[kind] = o.error ? { error: o.error } : !c ? { error: 'no reading' } : { at: c.at, value: c.value, unit }; };
      put('salinity', o.sal, 'PSU'); put('oxygen', o.o2, 'mg/L'); put('turbidity', o.turb, 'FTU');
    }
    return out;
  }
  return out;
}

const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = d => DIRS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

// The reading closest to a moment, within 90 minutes, from an hourly series.
function nearest(points, at) {
  let best = null;
  for (const p of points) {
    const d = Math.abs(p.at - at);
    if (d <= 90 * 60000 && (!best || d < Math.abs(best.at - at))) best = p;
  }
  return best;
}

const lastGoodOf = (prev, key) => prev?.last_good?.[key] || null;

// `byAgency`: the season block names each agency and its flags (a group
// other than Maryland). Maryland's report keeps its shape exactly (format 1,
// pinned by tests/golden-md.test.mjs), so it leaves this off.
export function build({ raw, config, calendar, now, previous = null, byAgency = false }) {
  const day = mdDate(now);
  const lastGood = {};
  const health = {};
  const mark = (group, ok, why) => {
    const h = health[group] ||= { ok: 0, failed: 0, notes: [] };
    if (ok) h.ok++; else { h.failed++; if (why && h.notes.length < 6) h.notes.push(why); }
  };

  // Alerts first: they go at the top.
  const al = P.nwsAlerts(raw['nws:alerts']);
  mark('National Weather Service', !al.error, al.error && `alerts: ${al.error}`);
  // An alert already over when the update runs is not shown as in force.
  const alerts = al.error ? null : al.alerts.filter(a => !P.alertOver(a, now)).map(a => ({
    event: a.event, headline: a.headline, severity: a.severity,
    area: a.area, zones: a.zones, ends: a.ends, expires: a.expires, until: a.until, sent: a.sent,
    // The Weather Service's message type and which messages it replaces or
    // cancels (when.js alertsInForce drops cancellations).
    ids: a.ids, messageType: a.messageType, refs: a.refs,
    regions: config.regions.filter(r => r.zones.some(z => a.zones.includes(z))).map(r => r.id),
    link: zonePage(config.regions.find(r => r.zones.some(z => a.zones.includes(z)))?.zones.find(z => a.zones.includes(z)) || config.regions[0].forecast_zone),
  }));

  const readingsById = {};
  const marked = new Set();
  const optional = {};
  const regions = config.regions.map(r => {
    const stations = r.stations.map(s => {
      const got = stationReadings(s, raw);
      const readings = {};
      for (const [kind, v] of Object.entries(got)) {
        const key = `${s.id}:${kind}`;
        const j = judge(v, { kind, now, config, lastGood: lastGoodOf(previous, key) });
        // Optional buoys (several are pulled for winter) are not counted as a
        // source failure: they are listed under "optional, not reporting".
        if (!s.optional && !marked.has(key)) mark(s.source === 'coops' ? 'NOAA tides and currents' : 'NOAA buoys (NDBC)', j.ok, !j.ok && `${s.name} ${kind.replace('_', ' ')}: ${j.why}`);
        marked.add(key);
        if (j.ok) {
          lastGood[key] = v.at.toISOString();
          readings[kind] = { ok: true, ...v, at: v.at.toISOString() };
        } else {
          if (j.last_good) lastGood[key] = j.last_good;
          readings[kind] = { ok: false, why: j.why, last_good: j.last_good, text: W.notReporting(j.last_good) };
        }
      }
      if (s.optional) {
        const live = Object.entries(readings).filter(([, v]) => v.ok).map(([k]) => k);
        optional[s.id] = { name: s.name, reporting: live };
      }
      // Water temperature trend from the month of hourly readings.
      if (readings.water_temperature?.ok && s.source === 'coops') {
        const series = P.coopsSeries(raw[`coops:${s.id}:water_temperature_month`]);
        const pts = series.points || [];
        const at = new Date(readings.water_temperature.at);
        const week = nearest(pts, new Date(at - 7 * 86400000)), month = nearest(pts, new Date(at - 30 * 86400000));
        readings.water_temperature.week_ago = week ? { value: week.value, at: week.at.toISOString() } : null;
        readings.water_temperature.month_ago = month ? { value: month.value, at: month.at.toISOString() } : null;
        readings.water_temperature.series = pts.map(p => [p.at.toISOString(), p.value]);
      }
      // Tides.
      let tide = null;
      if (s.tide) {
        const hl = P.coopsHilo(raw[`coops:${s.id}:hilo`]);
        const cv = P.coopsCurve(raw[`coops:${s.id}:curve`]);
        mark('NOAA tides and currents', !hl.error, hl.error && `${s.name} tide predictions: ${hl.error}`);
        if (!hl.error) {
          const next = hl.events.find(e => e.at > now) || null;
          tide = {
            ok: !!next,
            next: next && { ...next, at: next.at.toISOString() },
            events: hl.events.filter(e => mdDate(e.at) === day || (e.at > now && e.at - now < 24 * 3600000)).map(e => ({ ...e, at: e.at.toISOString() })),
            curve: cv.error ? null : cv.points.filter(p => mdDate(p.at) === day).map(p => [p.at.toISOString(), p.ft]),
          };
          const lvl = readings.water_level;
          if (lvl?.ok && !cv.error) {
            const pred = cv.points.find(p => p.at.toISOString() === lvl.at);
            if (pred) tide.vs_prediction = { diff: lvl.value - pred.ft, at: lvl.at };
          }
        } else tide = { ok: false, why: hl.error };
      }
      const meta = metaOf(raw, s);
      const st = { id: s.id, name: s.name, source: s.source, link: s.source === 'coops' ? coopsPage(s.id) : ndbcPage(s.id), lat: meta?.lat ?? null, lon: meta?.lon ?? null, readings, tide };
      readingsById[s.id] = st;
      return st;
    });

    // River flow at the fall line: one gauge (`river`), or several
    // (`rivers`, where a part of the Bay has more than one river; the report
    // then lists them all in `rivers` and names the first in `river`).
    const riverOf = rv => {
      const v = P.usgsLatest(raw[`usgs:${rv.id}`]);
      const j = judge(v, { kind: 'river', now, config, lastGood: lastGoodOf(previous, rv.id) });
      mark('U.S. Geological Survey', j.ok, !j.ok && `${rv.name}: ${j.why}`);
      if (j.ok) lastGood[rv.id] = v.at.toISOString(); else if (j.last_good) lastGood[rv.id] = j.last_good;
      return j.ok ? { ok: true, name: rv.name, link: usgsPage(rv.id), ...v, at: v.at.toISOString(), text: W.river(v, rv.name) }
        : { ok: false, name: rv.name, link: usgsPage(rv.id), why: j.why, text: `${rv.name}: ${W.notReporting(j.last_good)}` };
    };
    const riversOut = r.rivers ? r.rivers.map(riverOf) : null;
    const riverOut = riversOut ? riversOut[0] || null : r.river ? riverOf(r.river) : null;

    const fc = P.nwsForecast(raw[`nws:forecast:${r.forecast_zone}`]);
    const fcOk = !fc.error && (now - fc.updated) / 60000 <= config.fresh_minutes.forecast;
    mark('National Weather Service', fcOk, !fcOk && `${r.forecast_zone} forecast: ${fc.error || 'not updated for over 12 hours'}`);
    const forecast = fcOk ? { ok: true, zone: r.forecast_zone, updated: fc.updated.toISOString(), periods: fc.periods, link: zonePage(r.forecast_zone) }
      : { ok: false, zone: r.forecast_zone, why: fc.error || 'not updated for over 12 hours', link: zonePage(r.forecast_zone) };

    // Sun and moon, at the first station whose position the source gave.
    const pos = stations.find(s => s.lat != null);
    const sunT = pos ? sunTimes(day, pos.lat, pos.lon) : null;

    return {
      id: r.id, name: r.name, stations, river: riverOut, ...(riversOut ? { rivers: riversOut } : {}), forecast,
      season: seasonFor(calendar, day, r.id, config.links, r.agency || DEFAULT_AGENCY),
      sun: sunT ? { rise: sunT.rise.toISOString(), set: sunT.set.toISOString(), at: pos.name } : null,
    };
  });

  // Agreement between nearby sources: a difference is shown, not hidden.
  for (const pair of config.agree || []) {
    const a = readingsById[pair.a]?.readings[pair.what], b = readingsById[pair.b]?.readings[pair.what];
    if (a?.ok && b?.ok) {
      const diff = Math.abs(a.value - b.value);
      if (diff > pair.max_diff) {
        const t = `${diff.toFixed(1)} ${pair.unit}`;
        a.disagrees = W.disagree(readingsById[pair.b].name, t);
        b.disagrees = W.disagree(readingsById[pair.a].name, t);
      }
    }
  }

  // Each region's headline: the first station in its list that is reporting.
  for (const r of regions) {
    const firstOk = kind => r.stations.find(s => s.readings[kind]?.ok);
    const wt = firstOk('water_temperature'), wd = firstOk('wind'), sal = firstOk('salinity');
    const wv = firstOk('waves'), ox = firstOk('oxygen'), tb = firstOk('turbidity');
    const td = r.stations.find(s => s.tide?.ok);
    const todays = td ? td.tide.events.filter(e => mdDate(new Date(e.at)) === day).map(e => ({ ...e, at: new Date(e.at) })) : [];
    const fw = W.forecastWind(r.forecast);
    const at = (st, kind) => ({ ...st.readings[kind], at: new Date(st.readings[kind].at) });
    const wtR = wt?.readings.water_temperature;
    r.lines = {
      water: wt ? `${W.water({ ...wtR, at: new Date(wtR.at) }, wt.name)}${wtR.disagrees ? ` (${wtR.disagrees})` : ''}` : `Water temperature: ${W.notReporting(latestLastGood(r, 'water_temperature'))}`,
      week: wtR && wtR.week_ago !== undefined ? W.trend(wtR.week_ago ? wtR.value - wtR.week_ago.value : null, 'a week') : null,
      month: wtR && wtR.month_ago !== undefined ? W.trend(wtR.month_ago ? wtR.value - wtR.month_ago.value : null, 'a month') : null,
      tide: td ? W.tideDay(todays, td.name) : `Tide: ${W.notReporting(null)}`,
      forecast_wind: fw ? `Forecast (${fw.period}): ${fw.text}` : null,
      waves: wv ? W.waves(at(wv, 'waves'), wv.name) + (wv.readings.waves.converted ? ` (${W.convertedLength})` : '') : null,
      oxygen: ox ? W.oxygen(at(ox, 'oxygen'), ox.name) : null,
      turbidity: tb ? W.turbidity(at(tb, 'turbidity'), tb.name) : null,
      level: td?.tide?.vs_prediction ? W.levelVsPrediction(td.tide.vs_prediction.diff, new Date(td.tide.vs_prediction.at)) : null,
      wind: wd ? W.wind({ ...wd.readings.wind, at: new Date(wd.readings.wind.at) }, wd.name) + (wd.readings.wind.converted ? ` (${W.converted})` : '') : `Wind: ${W.notReporting(latestLastGood(r, 'wind'))}`,
      salinity: sal ? W.salinity(at(sal, 'salinity'), sal.name) : null,
      sun: W.sun(r.sun && { rise: new Date(r.sun.rise), set: new Date(r.sun.set) }),
    };
    r.has = { water: !!wt, tide: !!td, wind: !!wd, forecast_wind: !!fw };
    r.tides_today = todays.map(e => ({ type: e.type, at: e.at.toISOString(), ft: e.ft }));
  }

  const m = moon(now);
  const agencyId = r => config.regions.find(c => c.id === r.id)?.agency || DEFAULT_AGENCY;
  // Grouped by agency (a group other than Maryland): each flag names its
  // agency, and each agency has its own "checked" stamp.
  const seasonFlags = byAgency
    ? [...new Set(regions.filter(r => r.season.flag).map(r => `${AGENCIES[agencyId(r)]?.name || agencyId(r)}: ${r.season.flag}`))]
    : [...new Set([...regions.filter(r => r.season.flag).map(r => r.season.flag), autoReadFlag(calendar)].filter(Boolean))];
  // The calendar's age: Maryland DNR's for Maryland's report (as always);
  // for another group, its agency's when it has one, else the oldest.
  const groupAgencies = [...new Set(regions.map(agencyId))];
  const calAge = !byAgency ? calendarAge(calendar, now)
    : groupAgencies.map(a => calendarAgeByAgency(calendar, now, a)).sort((a, b) => (a.checked_at ? Date.parse(a.checked_at) : 0) - (b.checked_at ? Date.parse(b.checked_at) : 0))[0];
  const agencies = byAgency ? Object.fromEntries(groupAgencies.map(a => {
    const age = calendarAgeByAgency(calendar, now, a);
    const mine = regions.filter(r => agencyId(r) === a);
    return [a, { name: AGENCIES[a]?.name || a, link: agencyLink(a, config.links) || null, regions: mine.map(r => r.id),
      checked_at: age.checked_at, checked_by: age.by, stale: age.stale, empty: !!age.empty,
      flags: [...new Set(mine.filter(r => r.season.flag).map(r => r.season.flag))] }];
  })) : null;
  // A closed season (another agency's, never Maryland DNR's) is kept off
  // the post's striped bass words as a no-targeting day is.
  const noTargeting = regions.some(r => r.season.status === 'no-targeting' || r.season.status === 'closed');

  // The post is skipped, by rule, when the report cannot stand on its own.
  const skip = [];
  if (!alerts) skip.push('the Weather Service advisories could not be read');
  if (regions.filter(r => r.has.tide).length < 3) skip.push('fewer than three regions have a tide prediction');
  if (regions.filter(r => r.has.water).length < 3) skip.push('fewer than three regions have a water temperature');

  return {
    format: 1,
    day, title: `Chesapeake Bay report, ${fmtDay(now)}`,
    generated_at: mdStamp(now),
    alerts, alerts_error: al.error || null,
    regions,
    moon: { name: m.name, lit: Math.round(m.lit * 100), text: W.moonLine(m) },
    season: { calendar_checked_at: calAge.checked_at, calendar_checked_by: calAge.by, calendar_stale: calAge.stale, calendar_empty: !!calAge.empty, flags: seasonFlags, no_targeting: noTargeting, ...(agencies ? { agencies } : {}) },
    health: Object.entries(health).map(([name, h]) => ({ name, ok: h.ok, failed: h.failed, notes: h.notes })),
    optional_buoys: Object.entries(optional).map(([id, o]) => ({ id, name: o.name, reporting: o.reporting })),
    post: { skip: skip.length > 0, reasons: skip },
    footer: W.FOOTER, credits: W.CREDITS, links: config.links,
    last_good: lastGood,
  };
}

function latestLastGood(r, kind) {
  const ts = r.stations.map(s => s.readings[kind]?.last_good).filter(Boolean).sort();
  return ts.length ? ts[ts.length - 1] : null;
}

function metaOf(raw, s) {
  // Buoys: the position NDBC publishes on its station page, kept in the
  // configuration (a buoy that is offline still has a place on the map).
  if (s.source === 'ndbc') return s.lat != null ? { lat: s.lat, lon: s.lon } : null;
  if (s.source !== 'coops') return null;
  for (const p of s.products) {
    try { const m = JSON.parse(raw[`coops:${s.id}:${p}`]?.body || 'null')?.metadata; if (m?.lat) return { lat: Number(m.lat), lon: Number(m.lon) }; } catch { /* next */ }
  }
  return null;
}

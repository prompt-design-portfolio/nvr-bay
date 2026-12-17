// The Hot Map's daily ratings. A script, no AI: it reads the rules files,
// the named places, the day's report (for measured readings) and NOAA's tide
// and current predictions, and scores every place for every species with
// site/map/score.js, the same code the page uses to explain a rating.
//
// The ratings files hold no measured values. A place points at the station
// its reading comes from (and how far away it is); the page takes the value
// from the day's report, so the map, the report and the data file cannot
// disagree.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { scoreAt, bestWindow, grade, gradeAt, cutPoints, required, bayMiddle, contextFrom, partialCap, hourCaps, capsFor, peakOf, PILLS } from '../site/map/score.js';
import { seasonFor, DEFAULT_AGENCY } from './season.mjs';
import { sunTimes } from './sun.mjs';
import { mdDate, mdMidnight, addDays, coopsTime, fromCoops } from './time.mjs';
import { miles, inGeom, bbox } from '../tools/geo.mjs';

export const DAYS = 3, FIRST_HOUR = 4, LAST_HOUR = 21;
const COOPS = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const APP = 'nvr_bay_report';

// The rules, one per species. With a group other than Maryland, the
// group's overlay (rules/groups/<group>/overlay.yaml) is laid over each
// species: its regions, months, agency and notes replace the base file's,
// and the result carries the overlay's own version, status and reviewers
// (owners' Stage 1 plan, 17 Dec 2026). Maryland, and any group without an
// overlay, reads the species files exactly as they are.
export function loadRules(dir, group = null) {
  const base = fs.readdirSync(dir).filter(f => f.endsWith('.yaml')).sort().map(f => YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  if (!group || group === 'md') return base;
  const file = path.join(dir, 'groups', group, 'overlay.yaml');
  if (!fs.existsSync(file)) return base;
  return withOverlay(base, YAML.parse(fs.readFileSync(file, 'utf8')), path.relative(path.dirname(dir), file).split(path.sep).join('/'));
}

// Objects are merged key by key; a list or a value replaces the base's.
export function deepMerge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b) || !a || typeof a !== 'object' || Array.isArray(a)) return structuredClone(b);
  const out = structuredClone(a);
  for (const [k, v] of Object.entries(b)) out[k] = k in out ? deepMerge(out[k], v) : structuredClone(v);
  return out;
}

export function withOverlay(base, overlay, file = 'overlay') {
  const known = new Set(base.map(r => r.species));
  for (const sp of Object.keys(overlay.species || {})) if (!known.has(sp)) throw new Error(`${file} names "${sp}", which has no rules file.`);
  return base.map(r => {
    const o = overlay.species?.[r.species];
    // A species the overlay does not name is not rated in the group.
    const merged = o ? deepMerge(r, o) : { ...structuredClone(r), regions: [] };
    return {
      ...merged,
      base_version: r.version, version: overlay.version, status: overlay.status, reviewed_by: overlay.reviewed_by || [],
      ...(overlay.review_note ? { review_note: overlay.review_note } : {}),
      overlay: { group: overlay.group, file, ...(overlay.basis_note ? { basis_note: overlay.basis_note } : {}) },
    };
  });
}

// The hours the map covers: 4 am to 9 pm Maryland time, today and the next
// two days.
export function hoursFor(day) {
  const out = [];
  for (let d = 0; d < DAYS; d++) {
    const mid = mdMidnight(addDays(day, d)).getTime();
    for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) out.push(new Date(mid + h * 3600000).toISOString());
  }
  // mdMidnight gives Maryland midnight; across a clock change the hour
  // arithmetic above is still right because it counts real hours from it,
  // except on the change day itself, where it is off by one hour (accepted:
  // there is no clock change between December and March).
  return out;
}

// Requests for the predictions the places need, as { key, url }.
export function predictionPlan(places, now) {
  const start = coopsTime(mdMidnight(mdDate(now)));
  const reqs = [], seen = new Set();
  const add = (key, url) => { if (!seen.has(key)) { seen.add(key); reqs.push({ key, url }); } };
  for (const s of places.spots) {
    if (s.tide_station) add(`hot:tide:${s.tide_station.id}`, `${COOPS}?product=predictions&datum=MLLW&interval=hilo&station=${s.tide_station.id}&begin_date=${encodeURIComponent(start)}&range=${(DAYS + 1) * 24}&units=english&time_zone=gmt&format=json&application=${APP}`);
    if (s.current_station) add(`hot:cur:${s.current_station.id}:${s.current_station.bin}`, `${COOPS}?product=currents_predictions&station=${s.current_station.id}&bin=${s.current_station.bin}&begin_date=${encodeURIComponent(start)}&range=${(DAYS + 1) * 24}&interval=MAX_SLACK&units=english&time_zone=gmt&format=json&application=${APP}`);
  }
  return reqs;
}

const body = r => { try { return r?.status === 200 ? JSON.parse(r.body) : null; } catch { return null; } };
export function tideEvents(raw) {
  const d = body(raw);
  const p = (d?.predictions || []).filter(x => x.v !== '' && (x.type === 'H' || x.type === 'L'));
  return p.length ? p.map(x => ({ at: fromCoops(x.t).toISOString(), type: x.type === 'H' ? 'high' : 'low', ft: Number(x.v) })) : null;
}
export function currentEvents(raw) {
  const d = body(raw);
  const p = (d?.current_predictions?.cp || []).filter(x => ['flood', 'ebb', 'slack'].includes(x.Type));
  return p.length ? p.map(x => ({ at: fromCoops(x.Time).toISOString(), type: x.Type, kn: Math.abs(Number(x.Velocity_Major)) })) : null;
}

// Stations in the day's report that reported a reading of this kind. A
// reading the report marks as disagreeing with a nearby station is shown in
// the report as reported, but not used to rate a place: we cannot tell which
// of the two is right.
export function readingStations(report, kind) {
  const seen = new Map();
  for (const r of report.regions) for (const s of r.stations) {
    const v = s.readings?.[kind];
    if (s.lat != null && v?.ok && !v.disagrees && !seen.has(s.id)) seen.set(s.id, { id: s.id, name: s.name, lat: s.lat, lon: s.lon, value: v.value, at: v.at });
  }
  return [...seen.values()];
}
function nearestReading(list, spot, maxMiles) {
  let best = null;
  for (const s of list) { const d = miles([spot.lon, spot.lat], [s.lon, s.lat]); if (d <= maxMiles && (!best || d < best.d || (d === best.d && s.id < best.s.id))) best = { s, d }; }
  return best ? { ...best.s, miles: Math.round(best.d * 10) / 10 } : null;
}

// The ratings for every species. `yesterday` is { species: ratings } from
// the archive, or empty.
// `agencies`: each part of the Bay's agency ({ regionId: agencyId }, from
// the group's configuration); a part not named follows Maryland DNR.
// `placeAgency`: a place whose water another agency regulates, for the
// striped bass season only ({ placeId: agencyId }, from the group file's
// `place_agency`): Virginia water already on Maryland's map follows VMRC
// (owners' rule, 17 Dec 2026). Its gate is kept under "<part>@<agency>"
// and the place carries that key as `sa`.
export function buildRatings({ rulesList, places, report, raw, calendar, now, yesterday = {}, agencies = {}, placeAgency = {} }) {
  const day = report.day || mdDate(now);
  const hours = hoursFor(day);
  const t = hours.map(h => Date.parse(h));
  const nowIndex = Math.max(0, t.findLastIndex(x => x <= now.getTime()));
  const temps = readingStations(report, 'water_temperature'), sals = readingStations(report, 'salinity');
  const bayMid = bayMiddle(report);
  const links = report.links || {};
  // Predictions, shared by every place that uses the station.
  const tide = {}, cur = {};
  for (const s of places.spots) {
    if (s.tide_station && !(s.tide_station.id in tide)) { const ev = tideEvents(raw[`hot:tide:${s.tide_station.id}`]); tide[s.tide_station.id] = ev ? { name: s.tide_station.name, events: ev } : null; }
    if (s.current_station) { const k = `${s.current_station.id}:${s.current_station.bin}`; if (!(k in cur)) { const ev = currentEvents(raw[`hot:cur:${k}`]); cur[k] = ev ? { name: s.current_station.name, events: ev } : null; } }
  }
  // Sun by region and day, at the region's first station with a position.
  const regions = report.regions.map(r => r.id);
  const sun = {};
  for (const r of report.regions) {
    const pos = r.stations.find(s => s.lat != null);
    sun[r.id] = {};
    for (let d = 0; d < DAYS; d++) { const dd = addDays(day, d); const s = pos ? sunTimes(dd, pos.lat, pos.lon) : null; sun[r.id][dd] = s ? { rise: s.rise.toISOString(), set: s.set.toISOString(), at: pos.name } : null; }
  }
  const dayOf = i => addDays(day, Math.floor(i / (LAST_HOUR - FIRST_HOUR + 1)));
  // Zone membership: which places sit inside each fishing ground.
  const zoneSpots = places.zones.map(z => {
    const [w, s, e, n] = bbox(z.geometry);
    return places.spots.filter(p => p.id === z.id || (p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n && inGeom([p.lon, p.lat], z.geometry))).map(p => p.id);
  });

  const out = {};
  for (const rules of rulesList) {
    const f = rules.factors;
    // The gate for each day: in season by month, and the owners' striped
    // bass calendar where the rules say it applies.
    const gate = {};
    // The places another agency regulates for this fish's season: only a
    // fish on the season calendar, and only where the place's agency is not
    // already its part of the Bay's.
    const sa = {};
    if (rules.season_calendar && !rules.agency) for (const p of places.spots) {
      const a = placeAgency[p.id];
      if (a && a !== (agencies[p.region] || DEFAULT_AGENCY) && regions.includes(p.region)) sa[p.id] = `${p.region}@${a}`;
    }
    const gateKeys = [...regions, ...[...new Set(Object.values(sa))].sort()];
    for (let d = 0; d < DAYS; d++) {
      const dd = addDays(day, d), month = Number(dd.slice(5, 7));
      const regionStatus = {};
      for (const k of gateKeys) {
        const [r, own] = k.split('@');
        if (!rules.regions.includes(r)) { regionStatus[k] = { status: 'not_rated', line: `${rules.name} is not rated in this part of the Bay.` }; continue; }
        if (rules.season_calendar) {
          // A fish may follow another agency than its part of the Bay (rules' `agency`).
          const s = seasonFor(calendar, dd, r, links, own || rules.agency || agencies[r] || DEFAULT_AGENCY);
          regionStatus[k] = { status: s.status, line: s.line, link: s.link };
        } else regionStatus[k] = { status: 'open' };
      }
      gate[dd] = { in_season: rules.in_season.months.includes(month), peak: (rules.in_season.peak_months || []).includes(month), regions: regionStatus };
    }
    const rated = st => st === 'open' || st === 'catch-and-release';
    // Yesterday's best word for each place, for "Yesterday Good, today Fair".
    const ydWords = yesterday[rules.species] ? yesterdayWords(yesterday[rules.species], rules) : {};
    const spots = [];
    for (const p of places.spots) {
      if (!rules.regions.includes(p.region)) continue;
      const temp = f.temperature ? nearestReading(temps, p, f.temperature.max_miles) : null;
      const sal = f.salinity ? nearestReading(sals, p, f.salinity.max_miles) : null;
      const tideEv = p.tide_station && p.tide_station.miles <= (f.tide?.max_miles ?? Infinity) ? tide[p.tide_station.id]?.events : null;
      const curKey = p.current_station && p.current_station.miles <= (f.current?.max_miles ?? Infinity) ? `${p.current_station.id}:${p.current_station.bin}` : null;
      const curEv = curKey ? cur[curKey]?.events : null;
      const sc = [], pa = [], notes = new Set();
      // The place's references, exactly as written to the ratings file; the
      // context comes from them and the report, as on the page.
      const refs = { ...(temp ? { temp: { st: temp.id, mi: temp.miles } } : {}), ...(sal ? { sal: { st: sal.id, mi: sal.miles } } : {}), ...(tideEv ? { tide: p.tide_station.id } : {}), ...(curEv ? { cur: curKey } : {}) };
      const shared = { tide: Object.fromEntries(Object.entries(tide).filter(([, v]) => v)), cur: Object.fromEntries(Object.entries(cur).filter(([, v]) => v)), sun };
      for (let i = 0; i < hours.length; i++) {
        const dd = dayOf(i), g = gate[dd];
        if (!g.in_season || !rated(g.regions[sa[p.id] || p.region].status)) { sc.push(null); pa.push(0); continue; }
        const ctx = contextFrom(report, shared, p, refs, dd, bayMid);
        const r = scoreAt(p, rules, ctx, t[i]);
        if (r.not_rated) notes.add(r.not_rated);
        if (r.partial) notes.add(r.partial);
        sc.push(r.score); pa.push(r.partial ? 1 : 0);
      }
      const y = yesterday[rules.species]?.spots?.find(s => s.id === p.id);
      spots.push({
        // rg: the place's part of the Bay, for the hour cap of partial
        // ratings (score.js hourCaps, by part of the Bay since 16 Dec 2026).
        id: p.id, rg: p.region, ...(sa[p.id] ? { sa: sa[p.id] } : {}), sc, ...refs,
        // pa: 1 for each hour rated partially (missing some data, see
        // score.js gradeAt), written only when there is one.
        ...(pa.some(Boolean) ? { pa } : {}),
        ...(notes.size ? { nr: [...notes][0] } : {}),
        ...(y && y.peak != null ? { yd: y.peak, ...(y.pp ? { ydp: 1 } : {}) } : {}),
        ...(y && ydWords[p.id] ? { ydw: ydWords[p.id] } : {}),
      });
    }
    // The day's cut points (score.js cutPoints), from every rated
    // place-hour of each day; the words on the page and the best windows
    // come from them.
    const PER_DAY = LAST_HOUR - FIRST_HOUR + 1;
    // Only place-hours with full data set the cut points, so a place with
    // its full data is graded exactly as if no place were rated partially.
    // A day with no full-data place-hour at all takes its cut points from
    // the partial ones (they are still held at the cap).
    const cuts = {}, cutsFrom = {};
    for (let d = 0; d < DAYS; d++) {
      const fullHrs = [], partHrs = [];
      for (const s of spots) for (let i = d * PER_DAY; i < (d + 1) * PER_DAY; i++) if (s.sc[i] != null) (s.pa?.[i] ? partHrs : fullHrs).push(s.sc[i]);
      const dd = addDays(day, d);
      cutsFrom[dd] = fullHrs.length ? 'full' : partHrs.length ? 'partial' : null;
      cuts[dd] = cutPoints(fullHrs.length ? fullHrs : partHrs, rules);
    }
    const today = [0, PER_DAY];
    // Each hour's cap for partial ratings: the best word a full-data place
    // has then in the place's own part of the Bay, else anywhere on the Bay
    // (score.js hourCaps and capFor; none: the rules' cap alone).
    const caps = hourCaps(spots, hours.length, i => cuts[dayOf(i)], rules);
    for (const s of spots) {
      // The day's peak: the best hour by rankKey, so the best hour with full
      // data, else the best partial hour (pp: 1).
      const mine = capsFor(caps, s.rg);
      const pk = peakOf(s.sc, s.pa, rules, ...today, cuts[day], mine);
      s.best = bestWindow(hours, s.sc, rules, ...today, cuts[day], s.pa, mine);
      s.peak = pk ? pk.score : null;
      if (pk?.partial) s.pp = 1;
    }
    const byId = new Map(spots.map(s => [s.id, s]));
    const pct = v => (v == null ? null : Math.round(v * 100));
    const zones = places.zones.map((z, zi) => {
      const members = zoneSpots[zi].map(id => byId.get(id)).filter(Boolean);
      if (!members.length) return null;
      // A zone takes its best member with full data at that hour; only when
      // none has full data, its best partial member (and is partial).
      const pa = hours.map((_, i) => (members.some(m => m.sc[i] != null && !m.pa?.[i]) ? 0 : members.some(m => m.sc[i] != null) ? 1 : 0));
      const sc = hours.map((_, i) => { const v = members.filter(m => m.sc[i] != null && !!m.pa?.[i] === !!pa[i]).map(m => m.sc[i]); return v.length ? Math.max(...v) : null; });
      return { id: z.id, rg: z.region, spots: members.map(m => m.id), sc: sc.map(pct), ...(pa.some(Boolean) ? { pa } : {}) };
    }).filter(Boolean);
    // Scores are written as whole numbers out of 100 (the page divides by
    // 100); a third of the size of the file.
    for (const s of spots) { s.sc = s.sc.map(pct); s.peak = pct(s.peak); if (s.best) s.best.score = pct(s.best.score); }
    const cutsPct = Object.fromEntries(Object.entries(cuts).map(([d, c]) => [d, c ? Object.fromEntries(Object.entries(c).map(([k, v]) => [k, pct(v)])) : null]));
    const ydCut = yesterday[rules.species]?.cut;
    out[rules.species] = {
      format: 'nvr-hot-map-ratings/2', scale: 100, species: rules.species, name: rules.name,
      rules_version: rules.version, rules_status: rules.status, reviewed_by: rules.reviewed_by || [],
      day, generated_at: now.toISOString(), report_generated_at: report.generated_at,
      hours, now_index: nowIndex, gate, sun, bay_mid_temp_station_count: temps.length,
      // Grades: the share of the day's rated place-hours each word may take
      // (percent), each day's cut points (out of 100), and the factors a
      // place must have data for to be rated.
      grade_spread: rules.grade_spread || null, cuts: cutsPct, cuts_from: cutsFrom, required: required(rules),
      // Partial ratings: the best word a place missing data can get.
      partial: rules.partial ? { cap: partialCap(rules) } : null,
      ...(ydCut ? { yd_cut: ydCut } : {}),
      tide: Object.fromEntries(Object.entries(tide).filter(([, v]) => v)),
      cur: Object.fromEntries(Object.entries(cur).filter(([, v]) => v)),
      spots, zones,
    };
  }
  return out;
}

// Each place's best word on a ratings file's first day (its own day): the
// best hour by rankKey, graded with that day's cut points and the hour caps
// for partial ratings (by the place's part of the Bay, its `rg`; a file
// from before 16 Dec 2026 has none, so the Bay-wide cap). { id: word }.
export function peakWords(r, rules) {
  const k = r.scale || 1, per = Math.min(r.hours.length, LAST_HOUR - FIRST_HOUR + 1);
  const dayOfI = i => addDays(r.day, Math.floor(i / per));
  const cutAt = i => cutOf(r, dayOfI(i));
  const caps = hourCaps(r.spots, r.hours.length, cutAt, rules, k);
  const out = {};
  for (const s of r.spots) {
    const pk = peakOf(s.sc.map(v => (v == null ? null : v / k)), s.pa, rules, 0, per, cutAt(0), capsFor(caps, s.rg));
    if (pk) out[s.id] = pk.word;
  }
  return out;
}

// Yesterday's best word for each place from the archive's peaks: the word
// kept that day (`w`, since 16 Dec 2026), else, for a day kept before, its
// peak graded with that day's cut points, a partial one held at the cap and
// at the best word any place with full data had that day (the hourly caps
// were not kept). Nothing without that day's cut points. { id: word }.
export function yesterdayWords(y, rules) {
  const out = {};
  const cut = y.cut ? Object.fromEntries(Object.entries(y.cut).map(([k, v]) => [k, v == null ? null : v / 100])) : null;
  let dayBest = null;
  if (cut) for (const s of y.spots) if (!s.pp && s.peak != null) { const w = grade(s.peak / 100, rules, cut); if (w && (!dayBest || PILLS[w] > PILLS[dayBest])) dayBest = w; }
  for (const s of y.spots) {
    if (s.w) out[s.id] = s.w;
    else if (cut && s.peak != null) out[s.id] = gradeAt(s.peak / 100, rules, cut, !!s.pp, s.pp ? dayBest : null);
  }
  return out;
}

// For the index: each species' state today in one line.
export function summary(r, rules) {
  const g = r.gate[r.day];
  const rated = r.spots.filter(s => s.peak != null);
  const pw = peakWords(r, rules);
  const order = { prime: 5, very_good: 4, good: 3, fair: 2, poor: 1 };
  // The best word of a place with its full data, else the best partial one.
  const full = rated.filter(s => !s.pp), pool = full.length ? full : rated;
  const top = pool.map(s => pw[s.id]).filter(Boolean).sort((a, b) => order[b] - order[a])[0] || null;
  const words = {}; for (const s of rated) { const w = pw[s.id]; if (w) words[w] = (words[w] || 0) + 1; }
  return {
    species: r.species, name: r.name, rules_version: r.rules_version, rules_status: r.rules_status,
    in_season: g.in_season, peak_season: g.peak,
    regions: Object.fromEntries(Object.entries(g.regions).map(([k, v]) => [k, v.status])),
    rated: rated.length, partial: rated.filter(s => s.pp).length, top_word: top, peaks_by_word: words,
  };
}

// A day's cut points from a ratings file, back on the 0 to 1 scale.
export function cutOf(r, day) {
  const c = r.cuts?.[day];
  return c ? Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v == null ? null : v / (r.scale || 1)])) : null;
}

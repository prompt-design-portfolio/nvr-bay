// NVR Hot Map scoring: the one place a rating is worked out. The daily job
// uses it to write the ratings, and the page uses the same code to explain
// them, so the two can never disagree. No guesswork, no randomness: the same
// readings, predictions and rules always give the same rating.
//
// A rating is NVR's model of how well today's conditions and a place's
// charted structure line up for one species. It is not a measurement and
// not a promise of fish.

export const WORDS = [['prime', 'Prime'], ['very_good', 'Very good'], ['good', 'Good'], ['fair', 'Fair'], ['poor', 'Poor']];
export const WORD_LABEL = Object.fromEntries(WORDS);

export function word(score, rules) {
  if (score == null) return null;
  const w = rules.words;
  if (score >= w.prime) return 'prime';
  if (score >= w.very_good) return 'very_good';
  if (score >= w.good) return 'good';
  if (score >= w.fair) return 'fair';
  return 'poor';
}

// A value against a band: good inside [good_from, good_to], falling to poor
// at poor_below / poor_above, and "off" beyond off_below / off_above. Any
// edge the rules leave out is open-ended.
export function band(x, r) {
  const n = v => (v == null ? null : Number(v));
  const offAbove = n(r.off_above), offBelow = n(r.off_below), poorAbove = n(r.poor_above), poorBelow = n(r.poor_below);
  const goodFrom = n(r.good_from) ?? -Infinity, goodTo = n(r.good_to) ?? Infinity;
  if (offAbove != null && x > offAbove) return { s: 0, v: 'off_high', off: true };
  if (offBelow != null && x < offBelow) return { s: 0, v: 'off_low', off: true };
  if (x >= goodFrom && x <= goodTo) return { s: 1, v: 'good' };
  const POOR = 0.15;
  if (x < goodFrom) {
    if (poorBelow == null) return { s: 0.5, v: 'low' };
    if (x <= poorBelow) return { s: POOR, v: 'poor_low' };
    return { s: POOR + (1 - POOR) * (x - poorBelow) / (goodFrom - poorBelow), v: 'low' };
  }
  if (poorAbove == null) return { s: 0.5, v: 'high' };
  if (x >= poorAbove) return { s: POOR, v: 'poor_high' };
  return { s: 1 - (1 - POOR) * (x - goodTo) / (poorAbove - goodTo), v: 'high' };
}

// Tide stage at a time from NOAA's predicted highs and lows: rising if the
// next turn is a high, falling if it is a low.
export function tideStage(events, t) {
  const next = events.find(e => Date.parse(e.at) > t);
  if (!next) return null;
  return { stage: next.type === 'high' ? 'rising' : 'falling', until: next.at };
}

// Current at a time from NOAA's predicted maximum flood, maximum ebb and
// slack water. Where NOAA lists no slack between a flood and an ebb, the turn
// is taken as halfway between them.
export function turns(events) {
  const out = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.type === 'slack') out.push(Date.parse(e.at));
    const n = events[i + 1];
    if (n && e.type !== 'slack' && n.type !== 'slack' && e.type !== n.type) out.push((Date.parse(e.at) + Date.parse(n.at)) / 2);
  }
  return out;
}
export function currentStage(events, t, slackMinutes) {
  if (!events?.length || t < Date.parse(events[0].at) - 6 * 3600000 || t > Date.parse(events[events.length - 1].at) + 6 * 3600000) return null;
  const near = turns(events).some(x => Math.abs(x - t) <= slackMinutes * 60000);
  if (near) return { stage: 'slack' };
  // The strongest flow in this half-cycle: the nearest maximum event.
  const maxes = events.filter(e => e.type !== 'slack');
  if (!maxes.length) return null;
  const m = maxes.reduce((a, b) => (Math.abs(Date.parse(b.at) - t) < Math.abs(Date.parse(a.at) - t) ? b : a));
  return { stage: m.type, peak_at: m.at };
}

export function lightAt(sun, t, windowMinutes) {
  if (!sun) return null;
  const rise = Date.parse(sun.rise), set = Date.parse(sun.set), w = windowMinutes * 60000;
  if (Math.abs(t - rise) <= w || Math.abs(t - set) <= w) return 'low_light';
  if (t > rise && t < set) return 'day';
  return 'night';
}

// The kinds a place counts as for the tide rules: its own type, plus "edge"
// when the chart shows a drop-off next to it.
export function kinds(spot, rules) {
  const k = [spot.type];
  const e = rules.structure?.edge;
  if (e && spot.edge_ft != null && spot.edge_ft >= e.edge_ft) k.push('edge');
  return k;
}

export function structureScore(spot, rules) {
  const st = rules.structure;
  let s = st.scores[spot.type] ?? 0.5;
  const [a, b] = st.depth_ft || [0, 999];
  const [dmin, dmax] = spot.depth_ft || [null, null];
  const inDepth = dmin == null ? null : dmin <= b && (dmax == null ? dmin : dmax) >= a;
  if (inDepth === false) s *= 0.6;
  const edge = kinds(spot, rules).includes('edge');
  if (edge) s = Math.min(1, s + (st.edge?.edge_bonus || 0));
  return { s, depth: inDepth, edge };
}

// Everything for one place at one hour. `ctx` carries the readings already
// chosen for this place (water temperature and salinity values with their
// station), the tide and current predictions, the sun, the month and the
// Bay-wide middle water temperature for the seasonal rule.
export function scoreAt(spot, rules, ctx, t) {
  const f = rules.factors, parts = [];
  let wsum = 0, ssum = 0, off = null;
  const use = (key, weight, s, v, extra = {}) => { parts.push({ key, s, v, ...extra }); wsum += weight; ssum += weight * s; };
  const missing = [];

  const st = structureScore(spot, rules);
  use('structure', rules.structure.weight, st.s, spot.type, { depth: st.depth, edge: st.edge });

  if (f.temperature) {
    if (ctx.temp) {
      const b = band(ctx.temp.value, f.temperature);
      if (b.off) off = b.v === 'off_high' ? 'too_warm' : 'too_cold';
      use('temperature', f.temperature.weight, b.s, b.v);
    } else missing.push('temperature');
  }
  if (f.seasonal_temp && ctx.temp && ctx.bayMid != null) {
    const r = f.seasonal_temp, d = ctx.temp.value - ctx.bayMid;
    const cool = r.cool_months.includes(ctx.month), warm = r.warm_months.includes(ctx.month);
    if (cool || warm) {
      const want = cool ? 1 : -1;
      const v = d * want >= r.diff_f ? 'better' : d * want <= -r.diff_f ? 'worse' : 'similar';
      use('seasonal_temp', r.weight, v === 'better' ? 1 : v === 'worse' ? 0.25 : 0.6, v, { season: cool ? 'cool' : 'warm' });
    }
  }
  if (f.salinity) {
    if (ctx.sal) {
      const b = band(ctx.sal.value, f.salinity);
      if (b.off && !off) off = b.v === 'off_high' ? 'too_salty' : 'too_fresh';
      use('salinity', f.salinity.weight, b.s, b.v);
    } else missing.push('salinity');
  }
  let tide = null;
  if (f.tide) {
    tide = ctx.tide ? tideStage(ctx.tide, t) : null;
    if (tide) {
      const k = kinds(spot, rules), list = tide.stage === 'rising' ? f.tide.rising : f.tide.falling;
      const match = k.some(x => list.includes(x));
      use('tide', f.tide.weight, match ? f.tide.match : f.tide.other, tide.stage, { match, until: tide.until });
    } else missing.push('tide');
  }
  if (f.current) {
    const c = ctx.current ? currentStage(ctx.current, t, f.current.slack_minutes) : null;
    if (c) use('current', f.current.weight, c.stage === 'slack' ? f.current.slack : f.current.moving, c.stage, c.peak_at ? { peak_at: c.peak_at } : {});
    else missing.push('current');
  }
  if (f.light) {
    const l = lightAt(ctx.sun, t, f.light.window_minutes);
    if (l) use('light', f.light.weight, l === 'low_light' ? f.light.in_window : l === 'day' ? f.light.day : f.light.night, l);
  }
  const need = rules.not_rated_without || [];
  const lacking = need.filter(k => k === 'structure' ? false : missing.includes(k));
  if (lacking.length) return { score: null, not_rated: `no ${lacking.join(' or ')} prediction close enough`, parts, missing };
  if (off) return { score: 0, off, parts, missing };
  const score = Math.round((ssum / wsum) * 100) / 100;
  return { score, parts, missing };
}

// The hours of a run of days where a place rates highest: the longest run of
// hours, containing the best hour, within 0.03 of it. Null when nothing rates
// Fair or better.
export function bestWindow(hours, scores, rules, from = 0, to = hours.length) {
  let bi = -1;
  for (let i = from; i < to; i++) if (scores[i] != null && (bi < 0 || scores[i] > scores[bi])) bi = i;
  if (bi < 0 || scores[bi] < rules.words.fair) return null;
  const top = scores[bi];
  let a = bi, b = bi;
  while (a - 1 >= from && scores[a - 1] != null && scores[a - 1] >= top - 0.03) a--;
  while (b + 1 < to && scores[b + 1] != null && scores[b + 1] >= top - 0.03) b++;
  return { from: hours[a], to: new Date(Date.parse(hours[b]) + 3600000).toISOString(), score: top, word: word(top, rules) };
}

// Plain words for what helps and what hurts, from the same parts.
const TYPE = { bridge: 'bridge pilings', reef: 'artificial reef', ground: 'a named fishing ground', shoal: 'a charted shoal or lump', point: 'a point', creek: 'a creek or cove mouth' };
export function explain(result, ctx, fmtTime) {
  const helps = [], hurts = [];
  if (result.not_rated) return { helps, hurts, note: `Not rated: ${result.not_rated}.` };
  for (const p of result.parts) {
    const good = p.s >= 0.8, bad = p.s <= 0.4;
    let text = null;
    switch (p.key) {
      case 'structure':
        text = `${TYPE[p.v] || p.v}${p.edge ? ' on a charted drop-off' : ''}${p.depth === false ? ', outside the depth this species is usually rated for' : ''}`;
        break;
      case 'temperature': {
        const v = `${ctx.temp.value.toFixed(1)}°F water at ${ctx.temp.name} (${ctx.temp.miles} mi), ${fmtTime(ctx.temp.at)}`;
        text = { good: v, low: `${v}, cooler than this species' best`, high: `${v}, warmer than this species' best`, poor_low: `${v}, cold for this species`, poor_high: `${v}, warm for this species`, off_low: `${v}, below this species' limit`, off_high: `${v}, above this species' limit` }[p.v];
        break;
      }
      case 'seasonal_temp':
        text = p.v === 'similar' ? null : p.season === 'cool'
          ? (p.v === 'better' ? 'warmer than most of the Bay today (fish look for warmer water in the cool months)' : 'colder than most of the Bay today')
          : (p.v === 'better' ? 'cooler than most of the Bay today (fish look for cooler water in the warm months)' : 'warmer than most of the Bay today');
        break;
      case 'salinity': {
        const v = `salinity ${ctx.sal.value.toFixed(1)} PSU at ${ctx.sal.name} (${ctx.sal.miles} mi)`;
        text = p.v === 'good' ? v : p.v.endsWith('low') ? `${v}, fresher than this species likes` : `${v}, saltier than this species likes`;
        break;
      }
      case 'tide':
        text = `${p.v} tide until ${fmtTime(p.until)} (NOAA prediction)${p.match ? '' : ', not the stage this kind of place is rated best on'}`;
        break;
      case 'current':
        text = p.v === 'slack' ? 'slack water (little current)' : `moving water on the ${p.v} (NOAA prediction)`;
        break;
      case 'light':
        text = { low_light: 'low light around sunrise or sunset', day: 'daylight', night: 'dark' }[p.v];
        break;
    }
    if (!text) continue;
    if (good) helps.push(text); else if (bad) hurts.push(text);
  }
  for (const m of result.missing || []) hurts.push(`no ${m} reading or prediction close enough, left out of the rating`);
  const note = result.off ? { too_warm: 'Rated Poor: water above this species\' limit.', too_cold: 'Rated Poor: water below this species\' limit.', too_salty: 'Rated Poor: saltier than this species can take.', too_fresh: 'Rated Poor: fresher than this species can take.' }[result.off] : null;
  return { helps, hurts, note };
}

// What the page needs to explain a stored rating: the place's readings,
// taken from the day's report by the station the ratings file names, and
// the predictions and sun the ratings file carries. The daily job builds
// the same context from the same report.
export function bayMiddle(report) {
  const seen = new Map();
  for (const g of report.regions) for (const s of g.stations) if (s.lat != null && s.readings?.water_temperature?.ok && !s.readings.water_temperature.disagrees && !seen.has(s.id)) seen.set(s.id, s.readings.water_temperature.value);
  const a = [...seen.values()].sort((x, y) => x - y);
  return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
}
export function readingFor(report, ref, kind) {
  if (!ref) return null;
  for (const g of report.regions) for (const s of g.stations) if (s.id === ref.st && s.readings?.[kind]?.ok)
    return { id: s.id, name: s.name, link: s.link, value: s.readings[kind].value, at: s.readings[kind].at, miles: ref.mi };
  return null;
}
export function contextFrom(report, ratings, spot, rs, day, bayMid = bayMiddle(report)) {
  return {
    temp: readingFor(report, rs.temp, 'water_temperature'), sal: readingFor(report, rs.sal, 'salinity'),
    tide: rs.tide ? ratings.tide[rs.tide]?.events : null, current: rs.cur ? ratings.cur[rs.cur]?.events : null,
    sun: ratings.sun[spot.region]?.[day], month: Number(day.slice(5, 7)), bayMid,
  };
}

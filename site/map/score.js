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

// Grades by the day's spread. A fixed score for Prime let a hundred or more
// places tie at Prime in every hour, so every list was all Prime (red team,
// 14 Dec 2026). Each day, for each species, the rated place-hours are put in
// order and the top slices get the top words: with the rules' grade_spread
// of { prime: 5, very_good: 10, good: 20, fair: 30 }, Prime is at most the
// top 5% of the day's place-hours, Very good the next 10%, and so on; the
// rest are Poor. Scores tied at the edge of a slice all go to the lower
// word, so a slice is never bigger than its share.
//
// `scores` are every rated place-hour of one day (0 to 1). The cut for a
// word is the lowest score that still earns it; null means no place-hour
// earns it by the spread that day.
export function cutPoints(scores, rules) {
  const sl = rules.grade_spread;
  if (!sl) return null;
  const a = scores.filter(x => x != null).sort((x, y) => y - x);
  if (!a.length) return null;
  const out = {};
  let share = 0;
  for (const [k] of WORDS.slice(0, 4)) {
    share += Number(sl[k]) || 0;
    const max = Math.floor((a.length * share) / 100); // place-hours allowed at or above this word
    if (max >= a.length) { out[k] = a[a.length - 1]; continue; }
    // The first score outside the slice, and every score tied with it, stays out.
    let j = max - 1;
    while (j >= 0 && a[j] <= a[max]) j--;
    out[k] = j >= 0 ? a[j] : null;
  }
  return out;
}

// The word shown for a score: the lower of the word its score earns on the
// rules' own thresholds (rules.words) and the word the day's spread gives
// it (cut, from cutPoints). So a poor day has no Prime however the places
// rank, and on a good day only the top slice is Prime. Without cut points
// (rules with no grade_spread) the thresholds alone decide.
export function grade(score, rules, cut) {
  const w = word(score, rules);
  if (!w || !cut) return w;
  let j = WORDS.length - 1;
  for (let k = 0; k < WORDS.length - 1; k++) { const c = cut[WORDS[k][0]]; if (c != null && score >= c) { j = k; break; } }
  return WORDS[Math.max(WORDS.findIndex(([k]) => k === w), j)][0];
}
// Five pills for Prime down to one for Poor (by the word, not the raw score).
export const PILLS = { prime: 5, very_good: 4, good: 3, fair: 2, poor: 1 };

// Partial ratings (owner decision, Corey, 15 Dec 2026: "there always needs
// to be a hot map"). A place missing some of the data its species uses is
// rated on the factors it does have (scoreAt); nothing missing is given a
// value. Partial ratings are a fallback so the map is never empty, never a
// way to beat a measured place (Corey: "always go for the highest
// probability areas if there is truly no data to work with"). So its word is
// graded against the day's spread like any other, then held at the lower of
// the rules' `partial.cap` (Good) and `hourCap`, the best word any place with
// its full data has for that species at that hour in the place's own part
// of the Bay (hourCaps, capFor; 16 Dec 2026: a Bay-wide cap let partial
// Good places in the Potomac glow above the Potomac's measured Poor ones
// while its list led with Poor). When the place's part of the Bay has no
// full-data place that hour, the best full-data word anywhere on the Bay
// holds; with none at all, the rules' cap alone (Good). Missing data can
// never lift a place to Very good or Prime (the 14 Dec Fells Point case),
// nor above the measured places around it (the 14 Dec cold-day case: 387
// partial Good largemouth bass places against no full-data Good). Rules
// without a `partial` section rate no place partially.
export const partialCap = rules => (rules.partial ? rules.partial.cap || 'good' : null);
const wordIx = k => WORDS.findIndex(([x]) => x === k);
export function gradeAt(score, rules, cut, partial = false, hourCap = null) {
  const w = grade(score, rules, cut);
  const cap = partial ? partialCap(rules) : null;
  if (!w || !cap) return w;
  return WORDS[Math.max(wordIx(w), wordIx(cap), hourCap ? wordIx(hourCap) : 0)][0];
}
// The best word a place with its full data has at each hour, for each part
// of the Bay and for the whole Bay: the hour caps for partial ratings
// (gradeAt, through capFor). `spots` are a ratings file's places ({ sc, pa,
// rg }), `n` the number of hours, `cutAt(i)` that hour's day's cut points,
// with the scores' own scale divided by `k` (k = 100 for scores out of
// 100), and `regionOf(spot)` the place's part of the Bay (its `rg`, written
// by the build since 16 Dec 2026; the page looks older files' places up in
// places.json). Each hour is { all, by: { region: word } }; `all` is null
// where no place has full data that hour. The build (src/hotmap.mjs) and
// the page (map.js capAt) both use this, so the lists, dots and heat agree.
export function hourCaps(spots, n, cutAt, rules, k = 1, regionOf = s => s.rg ?? null) {
  const out = [];
  const rg = spots.map(s => regionOf(s));
  for (let i = 0; i < n; i++) {
    let all = null; const by = {};
    spots.forEach((s, j) => {
      const v = s.sc[i];
      if (v == null || s.pa?.[i]) return;
      const w = grade(v / k, rules, cutAt(i));
      if (!w) return;
      if (all == null || wordIx(w) < wordIx(all)) all = w;
      const r = rg[j];
      if (r != null && (by[r] == null || wordIx(w) < wordIx(by[r]))) by[r] = w;
    });
    out.push({ all, by });
  }
  return out;
}
// The cap for a partial place at hour i in part of the Bay `region`: the
// best full-data word there that hour, else anywhere on the Bay that hour,
// else null (the rules' cap alone).
export function capFor(caps, i, region) {
  const c = caps?.[i];
  if (c == null) return null;
  if (typeof c === 'string') return c;
  return (region != null && c.by?.[region]) || c.all || null;
}
// One place's caps for every hour (for peakOf and bestWindow).
export const capsFor = (caps, region) => (caps || []).map((_, i) => capFor(caps, i, region));
// The order of rated places for an hour (Corey's intent above): every
// place with its full data first, then the partial ones; within each, the
// better word first, then the higher score. For places with full data this
// is plain score order (the word only rises with the score).
export function rankKey(score, rules, cut, partial = false, hourCap = null) {
  const w = gradeAt(score, rules, cut, partial, hourCap);
  return [partial ? 0 : 1, w ? PILLS[w] : 0, score ?? -1];
}
export function compareRank(a, b) {
  for (let k = 0; k < 3; k++) if (a[k] !== b[k]) return b[k] - a[k];
  return 0;
}
// A place's best hour between `from` and `to` by rankKey (an hour with full
// data before any partial one): { i, score, partial, word }, or null when
// it has no rating then. `caps` are the place's own hour caps (capsFor).
export function peakOf(scores, pa, rules, from, to, cut, caps = null) {
  let bi = -1, bk = null;
  for (let i = from; i < to; i++) {
    if (scores[i] == null) continue;
    const k = rankKey(scores[i], rules, cut, !!pa?.[i], caps?.[i]);
    if (bi < 0 || compareRank(k, bk) < 0) { bi = i; bk = k; }
  }
  if (bi < 0) return null;
  const p = !!pa?.[bi];
  return { i: bi, score: scores[bi], partial: p, word: gradeAt(scores[bi], rules, cut, p, caps?.[bi]) };
}

// Every factor a species' rules use that needs data is required: a place
// without it is "not rated today" (as About says), never rated on what is
// left. Structure and light are always known. A rules file may name more in
// not_rated_without; it cannot name fewer.
export const NEEDS_DATA = ['temperature', 'salinity', 'tide', 'current'];
export function required(rules) {
  const need = new Set(NEEDS_DATA.filter(k => rules.factors?.[k]));
  for (const k of rules.not_rated_without || []) if (NEEDS_DATA.includes(k)) need.add(k);
  return NEEDS_DATA.filter(k => need.has(k));
}
const LACKING = {
  temperature: f => `measured water temperature within ${f.temperature.max_miles} miles`,
  salinity: f => `measured salinity within ${f.salinity.max_miles} miles`,
  // A station close enough whose predictions do not reach this hour is said
  // as such, not as "none close enough".
  tide: (f, ctx) => `NOAA tide prediction ${ctx.tide ? 'for this hour' : `within ${f.tide.max_miles ?? 12} miles`}`,
  current: (f, ctx) => `NOAA current prediction ${ctx.current ? 'for this hour' : `within ${f.current.max_miles ?? 8} miles`}`,
};
// The longer note under a place not rated for want of a temperature: its
// forecast table has a Water column, which is the NOAA Bay model's
// forecast, not a measurement, and the rating does not use it (P38).
export const TEMP_NOTE = 'The Water column in the forecast table below is the NOAA Chesapeake Bay model\'s forecast, not a measurement; the rating uses only measured water temperature.';
export const lacksTemperature = nr => typeof nr === 'string' && nr.includes('water temperature');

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
  const lacking = required(rules).filter(k => missing.includes(k));
  const why = lacking.length ? `no ${lacking.map(k => LACKING[k](f, ctx)).join(' and no ')}` : null;
  if (lacking.length && !rules.partial) return { score: null, not_rated: why, lacking, parts, missing };
  // A partial rating: the weighted mean of the factors the place has, and
  // which those are, for the label.
  const part = lacking.length ? { partial: why, lacking, basis: basisOf(parts) } : {};
  if (off) return { score: 0, off, parts, missing, ...part };
  const score = Math.round((ssum / wsum) * 100) / 100;
  return { score, parts, missing, ...part };
}
// "structure, tide and light": the factors a partial rating rests on.
const BASIS = { structure: 'structure', temperature: 'water temperature', salinity: 'salinity', tide: 'tide', current: 'current', light: 'light' };
export function basisOf(parts) {
  const a = parts.map(p => BASIS[p.key]).filter(Boolean);
  return a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] || '';
}
// The label for a partial rating, everywhere it shows.
export const partialText = (why, basis) => `Partial: ${why}. Rated on ${basis}`;

// The hours of a run of days where a place rates highest: the longest run of
// hours, containing the best hour, within 0.03 of it. Null when nothing rates
// Fair or better. `cut` is that day's cut points (see grade).
// `pa` marks the partial hours (1) and `caps` holds each hour's cap for them
// (the place's own, capsFor); the best hour is the best by rankKey, so an hour with full
// data beats a partial one, and the window only spans hours of the same kind.
export function bestWindow(hours, scores, rules, from = 0, to = hours.length, cut = null, pa = null, caps = null) {
  const part = i => !!pa?.[i];
  const pk = peakOf(scores, pa, rules, from, to, cut, caps);
  if (!pk || pk.word === 'poor') return null;
  const bi = pk.i, top = pk.score, p = pk.partial;
  let a = bi, b = bi;
  while (a - 1 >= from && scores[a - 1] != null && part(a - 1) === p && scores[a - 1] >= top - 0.03) a--;
  while (b + 1 < to && scores[b + 1] != null && part(b + 1) === p && scores[b + 1] >= top - 0.03) b++;
  return { from: hours[a], to: new Date(Date.parse(hours[b]) + 3600000).toISOString(), score: top, word: pk.word, ...(p ? { partial: true } : {}) };
}

// Plain words for what helps and what hurts, from the same parts.
//
// Tide and current are said together, as one statement, because they often
// differ: the current in the Bay keeps running out for a while after the
// tide has started to rise. "tide rising until 9:11 am, current still
// ebbing" is right; two separate lines ("rising tide", "moving water on the
// ebb") read as a mistake (red team P24).
//
// `opts.now`: the moment the visitor is looking, when the hour shown is the
// current hour. A tide turn already past by then is not listed as a plus
// (P10): the rating was worked out for the start of the hour.
// `opts.when`: how to print a measured time (the page adds how long ago it
// was measured, red team P1); predictions keep `fmtTime`.
const TYPE = { bridge: 'bridge pilings', reef: 'artificial reef', ground: 'a named fishing ground', shoal: 'a charted shoal or lump', point: 'a point', creek: 'a creek or cove mouth' };
const FLOW = { flood: 'flooding', ebb: 'ebbing' };
export function explain(result, ctx, fmtTime, opts = {}) {
  const helps = [], hurts = [];
  const when = opts.when || fmtTime;
  if (result.not_rated) return { helps, hurts, note: `Not rated: ${result.not_rated}.` };
  const put = (text, s) => { if (!text) return; if (s >= 0.8) helps.push(text); else if (s <= 0.4) hurts.push(text); };
  const tide = result.parts.find(p => p.key === 'tide'), cur = result.parts.find(p => p.key === 'current');
  const turned = tide && opts.now != null && Date.parse(tide.until) <= opts.now;
  // The current, in words that agree with the tide shown beside it: "still"
  // only when the tide is in the same line, never on its own (P24).
  const flow = (c, beside = false) => {
    if (!c || c.v === 'slack') return null;
    const against = beside && tide && ((tide.v === 'rising' && c.v === 'ebb') || (tide.v === 'falling' && c.v === 'flood'));
    return `current ${against ? 'still ' : ''}${FLOW[c.v] || c.v}`;
  };
  for (const p of result.parts) {
    let text = null;
    switch (p.key) {
      case 'structure':
        text = `${TYPE[p.v] || p.v}${p.edge ? ' on a charted drop-off' : ''}${p.depth === false ? ', outside the depth this species is usually rated for' : ''}`;
        break;
      case 'temperature': {
        const v = `${ctx.temp.value.toFixed(1)}°F water at ${ctx.temp.name} (${ctx.temp.miles} mi), ${when(ctx.temp.at)}`;
        text = { good: v, low: `${v}, cooler than this species' best`, high: `${v}, warmer than this species' best`, poor_low: `${v}, cold for this species`, poor_high: `${v}, warm for this species`, off_low: `${v}, below this species' limit`, off_high: `${v}, above this species' limit` }[p.v];
        break;
      }
      case 'seasonal_temp':
        text = p.v === 'similar' ? null : p.season === 'cool'
          ? (p.v === 'better' ? 'warmer than most of the Bay today (fish look for warmer water in the cool months)' : 'colder than most of the Bay today')
          : (p.v === 'better' ? 'cooler than most of the Bay today (fish look for cooler water in the warm months)' : 'warmer than most of the Bay today');
        break;
      case 'salinity': {
        const v = `salinity ${ctx.sal.value.toFixed(1)} PSU at ${ctx.sal.name} (${ctx.sal.miles} mi)${ctx.sal.at ? `, ${when(ctx.sal.at)}` : ''}`;
        text = p.v === 'good' ? v : p.v.endsWith('low') ? `${v}, fresher than this species likes` : `${v}, saltier than this species likes`;
        break;
      }
      case 'tide': {
        if (turned) { if (p.s >= 0.8) hurts.push(`the ${p.v} tide turned at ${fmtTime(p.until)} (NOAA prediction); this hour was rated for the ${p.v} tide`); continue; }
        // When both are pluses they go in one line; the current's own line
        // is then left out below.
        const both = cur && cur.s >= 0.8 && p.s >= 0.8 ? flow(cur, true) : null;
        text = `tide ${p.v} until ${fmtTime(p.until)}${both ? `, ${both} (NOAA predictions)` : ' (NOAA prediction)'}${p.match ? '' : ', not the stage this kind of place is rated best on'}`;
        break;
      }
      case 'current':
        if (tide && !turned && tide.s >= 0.8 && p.s >= 0.8 && p.v !== 'slack') continue;
        text = p.v === 'slack' ? 'slack water, little current (NOAA prediction)' : `${flow(p)} (NOAA prediction)`;
        break;
      case 'light':
        text = { low_light: 'low light around sunrise or sunset', day: 'daylight', night: 'dark' }[p.v];
        break;
    }
    put(text, p.s);
  }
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

// Wind, gusts and waves beside a rating (rules/shared/conditions.yaml). They
// never change a score. `r` is the place's own hourly forecast ({ wspd, gust }
// in knots, wave in feet); `sp` prints a speed in the visitor's unit. Each
// setting that is reached gives a short flag for beside the word and a line
// for "Working against it" saying which number and whose it is.
export function conditionFlags(r, cond, sp = kn => `${Math.round(kn)} kn`) {
  const out = [];
  if (!r || !cond) return out;
  // The setting in knots, as published, and in the visitor's unit beside it
  // when that is not knots: "18 kn ≈ 21 mph" (never a line in two units).
  const kn = x => { const v = sp(x), k = `${x} kn`; return v === k ? k : `${k} ≈ ${v}`; };
  const w = cond.strong_wind, g = cond.gusts || (cond.strong_wind?.gust_kn != null ? { gust_kn: cond.strong_wind.gust_kn } : null), v = cond.waves;
  if (w?.wind_kn != null && r.wspd != null && r.wspd >= w.wind_kn)
    out.push({ kind: 'wind', flag: `Strong wind: ${sp(r.wspd)}`, line: `Strong wind: forecast ${sp(r.wspd)} (NWS small craft range starts at ${kn(w.wind_kn)})` });
  if (g?.gust_kn != null && r.gust != null && r.gust >= g.gust_kn)
    out.push({ kind: 'gust', flag: `Gusts ${sp(r.gust)}`, line: `Gusts: forecast ${sp(r.gust)} (NVR's own setting, ${kn(g.gust_kn)}; the Weather Service publishes no gust number for this)` });
  if (v?.waves_ft != null && r.wave != null && r.wave >= v.waves_ft)
    out.push({ kind: 'waves', flag: `Waves ${v.waves_ft} ft+`, line: `Waves ${v.waves_ft} ft+: forecast ${r.wave.toFixed(1)} ft (the Weather Service's Wakefield office uses ${v.waves_ft} ft for a Small Craft Advisory on the Bay)` });
  return out;
}

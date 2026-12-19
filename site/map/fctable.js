// The sideways forecast table ("the strip"): time runs left to right, one
// narrow column per forecast time, the row names fixed on the left, the
// colours from the map's own wind and wave scales, and a thin ribbon of the
// whole forecast under it. Plain browser module, no build step; styles in
// fctable.css.
//
// The rules (NVR): every value shown is the one the source gave for its own
// square at that exact time. A slot with no value shows a dash (or a dot
// where the source runs every 3 hours between two values); nothing is filled
// in, smoothed or averaged. Columns are the forecast times that exist: where
// the step changes from hourly to 3-hourly to 6-hourly a short note says so.
// The 12-hour rain chance is one cell across its own 12 hours, labelled
// "12 h", never repeated per hour. Everything here is Forecast, labelled so,
// with its source and issue time under it; no measured value is shown here.
// Gold marks only the chosen hour, the headings and the hours inside the
// visitor's own limits (an underline, never a cell's fill).
//
// The colour scales are not copied here. forecast.js keeps WASH, WASH_ALPHA
// and BREAKS private, so the caller passes them in (opts.scales) and a colour
// in the table always means what it means on the map. With no scales, cells
// are left uncoloured rather than coloured from a made-up scale.
//
// Usage:
//   const strip = renderStrip(box, { series: { n, w, c }, pop12, meta,
//     selectedHour, limits, units: 'kn' | 'mph', detail: 'basic' | 'detailed',
//     onPickHour: hr => ..., offline: { issued, now } | null,
//     scales: { wash: WASH, alpha: WASH_ALPHA, breaks: BREAKS }, place: { lat, lon } });
//   strip.select(hr)    marks another hour (the time bar moved) without a redraw
//   strip.update(opts)  redraws with changed options, keeping the scroll place
// Hours (selectedHour, pop12, onPickHour) count from meta.base, as
// meta.table_hours does.

import { compass, checkLimits } from './forecast.js';

const TZ = 'America/New_York';
const MPH = 1.150779; // the same factor as forecast.js
const HOUR = 3600000;
const F_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hour12: true });
const F_TIME = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const F_WDAY = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const F_DATE = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const F_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtTime = t => F_TIME.format(new Date(t)).toLowerCase().replace(':00', '');
const fmtDay = t => F_WDAY.format(new Date(t));
const fmtDate = t => F_DATE.format(new Date(t)).replace(',', '');
const dayKey = t => F_KEY.format(new Date(t));
const hourParts = t => { const [n, ap] = F_HOUR.format(new Date(t)).split(' '); return [n, (ap || '').toLowerCase()]; };

const h = (tag, attrs = {}, ...kids) => {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
};
const SVG = 'http://www.w3.org/2000/svg';
const svg = (html, cls) => { const s = document.createElementNS(SVG, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.setAttribute('class', cls); s.innerHTML = html; return s; };

// ---------- colour: the map's own scale, text that reads on it ----------
const lum = c => { const l = c.map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// The chip colours exactly as the map's legend draws them: the wash at its
// strength over the black water.
export function chipColours(scales) {
  if (!scales?.wash) return null;
  const a = scales.alpha ?? 1;
  return scales.wash.map(c => c.map(x => Math.round(x * a)));
}
// The scale step for a value: as the legend reads, "<5", "5", ... "25+".
export const stepOf = (v, breaks) => breaks.filter(b => v >= b).length;
// Black or white text, whichever has more contrast on the colour.
export const inkFor = rgb => (ratio(rgb, [0, 0, 0]) >= ratio(rgb, [255, 255, 255]) ? '#000' : '#fff');

// ---------- sun: night icons after sunset ----------
// The sun's height over the horizon (degrees) at a place and time, from the
// usual low-precision solar formulas (good to about a minute of time).
function sunAlt(ms, lat, lon) {
  const r = Math.PI / 180, d = ms / 86400000 - 10957.5;
  const g = (357.529 + 0.98560028 * d) * r, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = (23.439 - 0.00000036 * d) * r;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = (gmst * 15 + lon) * r - ra;
  return Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(ha)) / r;
}

// ---------- sky: a small drawing from the cloud cover ----------
// The Weather Service's own words for sky cover: 0-25% clear or mostly
// clear, 26-50% partly cloudy, 51-87% mostly cloudy, 88-100% overcast.
const SKY = [[25, 'clear', 'Clear'], [50, 'partly', 'Partly cloudy'], [87, 'mostly', 'Mostly cloudy'], [100, 'overcast', 'Overcast']];
const skyOf = pct => SKY.find(([m]) => pct <= m) || SKY[3];
const SUN = '<circle cx="9" cy="9" r="4" fill="#fff"/><g stroke="#fff" stroke-width="1.6" stroke-linecap="round"><path d="M9 1.5v2M9 14.5v2M1.5 9h2M14.5 9h2M3.7 3.7l1.4 1.4M12.9 12.9l1.4 1.4M3.7 14.3l1.4-1.4M12.9 5.1l1.4-1.4"/></g>';
const MOON = '<path d="M12.5 3.2A6.5 6.5 0 1 0 15 14a5.2 5.2 0 0 1-2.5-10.8z" fill="#fff"/>';
const CLOUD = (o, big) => `<path d="${big ? 'M6 20h12.5a4.5 4.5 0 0 0 .4-9A6 6 0 0 0 7.4 12 4 4 0 0 0 6 20z' : 'M10 20h9a3.5 3.5 0 0 0 .3-7 4.6 4.6 0 0 0-8.8 1.2A3 3 0 0 0 10 20z'}" fill="#a3a3a3" stroke="#000" stroke-width="1" opacity="${o}"/>`;
function skyIcon(pct, night) {
  const [, k] = skyOf(pct), body = night ? MOON : SUN;
  const art = k === 'clear' ? `<g transform="translate(3 3)">${body}</g>`
    : k === 'partly' ? `${body}${CLOUD(1, false)}`
      : k === 'mostly' ? `<g transform="translate(-1 -1) scale(.8)">${body}</g>${CLOUD(1, true)}`
        : `${CLOUD(0.75, false).replace('M10 20', 'M7 15').replace(/fill="#a3a3a3"/, 'fill="#737373"')}${CLOUD(1, true)}`;
  return svg(art, 'fcs-sky');
}
// The issue a value came from: the source's earlier issue where meta names
// one for that time (an hour, or a rain period by its end), else its newest.
const isoKey = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
const issueOf = (meta, name, ms) => { const l = meta?.layers?.[name]; return l?.ok ? (l.earlier?.[isoKey(ms)] || l.issued || null) : null; };
const issuedWords = is => (is ? `issued ${fmtDay(is)} ${fmtTime(is)}` : 'issue time not given');
const arrow = deg => { const s = svg('<path d="M12 2l6 9h-4v11h-4V11H6z" fill="currentColor"/>', 'fcs-arr'); s.style.transform = `rotate(${Math.round(deg)}deg)`; return s; };

// ---------- the strip ----------
export function renderStrip(container, opts) {
  let o = { units: 'kn', detail: 'basic', sources: true, ...opts };
  const root = h('div.fcs');
  container.replaceChildren(root);
  let cols = [], wrap = null, frame = null, table = null;

  function columns() {
    const { meta, series = {} } = o;
    const base = Date.parse(meta.base), now = o.offline?.now != null ? Date.parse(o.offline.now) || o.offline.now : (o.now ?? Date.now());
    const n = series.n?.v || {}, w = series.w?.v || {}, c = series.c?.v || {};
    const val = (g, f, x) => { const a = g[f]; const v = a ? a[x] : null; return v == null || !Number.isFinite(v) ? null : v; };
    const out = [];
    meta.table_hours.forEach((hr, x) => {
      const t = base + hr * HOUR;
      // Online, the hours already gone are left out (as the old table did);
      // offline, they stay and are greyed.
      if (!o.offline && t < now - HOUR) return;
      const r = {
        x, hr, t,
        wspd: val(n, 'wspd', x), gust: val(n, 'gust', x), wdir: val(n, 'wdir', x), air: val(n, 'air', x), sky: val(n, 'sky', x),
        wave: val(w, 'wave', x), per: val(w, 'per', x), wvdir: val(w, 'wvdir', x),
        water: val(c, 'water', x), cur: val(c, 'cur', x), curdir: val(c, 'curdir', x), salt: val(c, 'salt', x),
      };
      // A column is a forecast time some source gave a value for.
      if (['wspd', 'gust', 'wdir', 'air', 'sky', 'wave', 'per', 'wvdir', 'water', 'cur', 'curdir', 'salt'].some(k => r[k] != null)) {
        r.past = !!o.offline && t < Math.floor(now / HOUR) * HOUR;
        out.push(r);
      }
    });
    return out;
  }

  // A missing value between two values in the same row (the source runs
  // every 3 hours there while another source is hourly): a dot. Elsewhere a
  // dash. Neither stands for a number. A dot only where the values on
  // either side are exactly 3 hours apart.
  const between = (field, i) => {
    let a = i - 1, b = i + 1;
    while (a >= 0 && cols[a][field] == null) a--;
    while (b < cols.length && cols[b][field] == null) b++;
    return a >= 0 && b < cols.length && cols[b].hr - cols[a].hr === 3;
  };
  const blank = (field, i, attrs = {}) => {
    const gap = between(field, i);
    return h(`td.fcs-na${gap ? '.fcs-gap' : ''}`, { 'data-c': i, title: gap ? 'No value for this hour: the source gives this every 3 hours here' : 'No forecast value for this hour', ...attrs }, gap ? '·' : '—');
  };

  function draw() {
    const keepLeft = wrap ? wrap.scrollLeft : null;
    cols = columns();
    const chip = chipColours(o.scales), br = o.scales?.breaks || {};
    const mph = o.units === 'mph', su = mph ? 'mph' : 'kn';
    const sp = kn => String(Math.round(mph ? kn * MPH : kn));
    const lim = o.limits || {};
    const lset = { speed: kn => (kn == null ? null : mph ? kn * MPH : kn), su: () => su };
    const kids = [];
    if (o.offline) kids.push(h('p.fcs-off', { role: 'status' }, `No signal. Forecast issued ${o.offline.issued ? `${fmtDay(o.offline.issued)} ${fmtTime(o.offline.issued)}` : 'at an unknown time'}.`));
    kids.push(h('p.fcs-head', h('span.tag', 'Forecast'), ' Hour by hour. ', h('b', 'Not for navigation.')));
    if (!cols.length) {
      kids.push(h('p.nr', 'No forecast values for the hours ahead at this place.'));
      root.replaceChildren(...kids); wrap = null; return;
    }
    const painted = (v, scale, txtKids, attrs, i, rowCls = '') => {
      const past = cols[i].past;
      let style = null;
      if (chip && scale && !past) { const rgb = chip[Math.min(chip.length - 1, stepOf(v, scale))]; style = `background:rgb(${rgb.join(',')});color:${inkFor(rgb)}`; }
      return h(`td.fcs-v${rowCls}${style ? '.fcs-paint' : ''}`, { 'data-c': i, style, ...attrs }, ...txtKids);
    };
    const when = r => `${fmtDay(r.t)} ${fmtTime(r.t)}`;
    const ROWS = [
      { key: 'wind', label: 'Wind', unit: su, cls: '.fcs-wind', cell: (r, i) => (r.wspd == null ? blank('wspd', i) : painted(r.wspd, br.wind, [h('span.fcs-n', sp(r.wspd)), r.wdir != null ? arrow(r.wdir + 180) : null, h('span.fcs-dir', compass(r.wdir))], { 'aria-label': `${when(r)}: wind ${sp(r.wspd)} ${su}${r.wdir != null ? ` from ${compass(r.wdir)}` : ''}` }, i)) },
      { key: 'gust', label: 'Gust', unit: su, cell: (r, i) => (r.gust == null ? blank('gust', i) : painted(r.gust, br.wind, [sp(r.gust)], { 'aria-label': `${when(r)}: gusts ${sp(r.gust)} ${su}` }, i)) },
      { key: 'waves', label: 'Waves', unit: 'ft · s', cls: '.fcs-waves', cell: (r, i) => (r.wave == null ? blank('wave', i) : painted(r.wave, br.waves, [h('span.fcs-n', r.wave.toFixed(1)), h('span.fcs-per', r.per != null ? r.per.toFixed(1) : '—')], { 'aria-label': `${when(r)}: waves ${r.wave.toFixed(1)} ft${r.per != null ? `, period ${r.per.toFixed(1)} s` : ''}` }, i)) },
      { key: 'sky', label: 'Sky', unit: 'cloud', cell: (r, i) => {
        if (r.sky == null) return blank('sky', i);
        const pl = o.place || (o.series?.n?.src ? { lat: o.series.n.src[0], lon: o.series.n.src[1] } : null);
        const night = pl ? sunAlt(r.t, pl.lat, pl.lon) < -0.833 : false;
        const word = skyOf(r.sky)[2], is = issuedWords(issueOf(o.meta, 'sky', r.t));
        return h('td.fcs-v', { 'data-c': i, title: `${word}, ${Math.round(r.sky)}% cloud cover${night ? ', night' : ''}, ${is}` }, skyIcon(r.sky, night), h('span.vh', `${word}, ${Math.round(r.sky)}% cloud cover`));
      } },
      { key: 'rain', label: 'Rain', unit: 'chance', rain: true },
      { key: 'air', label: 'Air', unit: '°F', cell: (r, i) => (r.air == null ? blank('air', i) : h('td.fcs-v', { 'data-c': i }, String(Math.round(r.air)))) },
    ];
    if (o.detail === 'detailed') ROWS.push(
      { key: 'water', label: 'Water', unit: '°F', cell: (r, i) => (r.water == null ? blank('water', i) : h('td.fcs-v.fcs-sm', { 'data-c': i }, r.water.toFixed(1))) },
      { key: 'cur', label: 'Current', unit: 'kn to', cls: '.fcs-cur', cell: (r, i) => (r.cur == null ? blank('cur', i) : painted(r.cur, br.current, [h('span.fcs-n', r.cur.toFixed(1)), r.curdir != null ? arrow(r.curdir) : null, h('span.fcs-dir', compass(r.curdir))], { 'aria-label': `${when(r)}: current ${r.cur.toFixed(1)} kn${r.curdir != null ? ` toward ${compass(r.curdir)}` : ''}` }, i)) },
      { key: 'salt', label: 'Salinity', unit: 'PSU', cell: (r, i) => (r.salt == null ? blank('salt', i) : h('td.fcs-v.fcs-sm', { 'data-c': i }, r.salt.toFixed(1))) },
      { key: 'brg', label: 'Wind from', unit: '°', cell: (r, i) => (r.wdir == null ? blank('wdir', i) : h('td.fcs-v', { 'data-c': i, 'aria-label': `${when(r)}: wind from ${Math.round(r.wdir)} degrees` }, String(Math.round(r.wdir) % 360))) },
    );
    const lab = (l, u) => h('th.fcs-lab', { scope: 'row' }, h('span.fcs-l', l), u ? h('span.fcs-u', u) : null);

    // Days over their hours, Maryland time, a line at each midnight.
    const days = [];
    cols.forEach((r, i) => { const k = dayKey(r.t); if (!days.length || days[days.length - 1].k !== k) days.push({ k, i, n: 0, t: r.t }); days[days.length - 1].n++; r.mid = i > 0 && days[days.length - 1].i === i; });
    const mid = i => (cols[i].mid ? '.fcs-mid' : '');
    const dayRow = h('tr.fcs-days', h('td.fcs-lab.fcs-corner'), ...days.map(d => h(`th.fcs-day${d.i > 0 ? '.fcs-mid' : ''}`, { scope: 'colgroup', colspan: d.n }, h('span.fcs-sticky', fmtDate(d.t)))));

    // Where the step changes: one short note at the change.
    const stepOfCol = i => (cols.length < 2 ? 1 : i === 0 ? cols[1].hr - cols[0].hr : cols[i].hr - cols[i - 1].hr);
    const marks = [];
    const sparseAt = cols.findIndex((r, i) => r.wspd == null && between('wspd', i));
    let last = stepOfCol(0);
    cols.forEach((r, i) => {
      const s = stepOfCol(i);
      if (i === sparseAt && s === 1) marks.push([i, 'Wind, air and sky every 3 hours']);
      if (i > 0 && s !== last) marks.push([i, s === 1 ? 'Hourly from here' : `Every ${s} hours from here`]);
      last = s;
    });
    const stepRow = marks.length ? h('tr.fcs-steps', h('td.fcs-lab.fcs-corner'), ...(marks[0][0] > 0 ? [h('td', { colspan: marks[0][0] })] : []),
      ...marks.map(([i, txt], k) => h(`td.fcs-note${mid(i)}`, { colspan: (marks[k + 1]?.[0] ?? cols.length) - i }, h('span.fcs-sticky', txt)))) : null;

    // The hour row: a button per column (keyboard), the visitor's limits.
    const hourRow = h('tr.fcs-hours', lab('Hour', null), ...cols.map((r, i) => {
      const [n, ap] = hourParts(r.t), c = checkLimits(r, lim, lset);
      const inl = c?.state === 'in';
      return h(`th.fcs-hr${mid(i)}${inl ? '.fcs-in' : ''}${r.past ? '.fcs-past' : ''}`, { scope: 'col', 'data-c': i },
        h('button', { type: 'button', tabindex: '-1', 'data-hr': r.hr, 'aria-label': `${fmtDay(r.t)} ${fmtTime(r.t)}${inl ? ', inside your limits' : c?.state === 'over' ? `, outside your limits: ${c.text}` : ''}` }, h('span.fcs-n', n), h('span.fcs-ap', ap)));
    }));

    const body = ROWS.map(row => {
      if (row.rain) return rainRow(lab(row.label, row.unit), mid);
      return h(`tr${row.cls || ''}`, lab(row.label, row.unit), ...cols.map((r, i) => { const td = row.cell(r, i); if (r.mid) td.classList.add('fcs-mid'); if (r.past) td.classList.add('fcs-past'); return td; }));
    });
    table = h('table.fcs-t', h('caption.vh', `Forecast for this place, one column per forecast time from ${fmtDate(cols[0].t)} ${fmtTime(cols[0].t)} to ${fmtDate(cols[cols.length - 1].t)} ${fmtTime(cols[cols.length - 1].t)}, Maryland time. Speeds in ${mph ? 'miles per hour' : 'knots'}. Not for navigation.`),
      h('colgroup', h('col.fcs-labcol'), ...cols.map(() => h('col.fcs-col'))),
      h('thead', dayRow, stepRow, hourRow), h('tbody', ...body));
    wrap = h('div.fcs-wrap', { tabindex: '0', role: 'region', 'aria-label': 'Forecast table. It scrolls sideways.' }, table);
    // "Not for navigation" under the table and its ribbon as well as above
    // it, held at the foot of the screen while the table is in view, so it
    // is in sight however far the sheet is scrolled.
    kids.push(wrap, ribbon(chip, br, days), h('p.fcs-nav', h('span.tag', 'Forecast'), ' ', h('b', 'Not for navigation.')));
    if (o.sources && o.meta.layers) kids.push(sources());
    root.replaceChildren(...kids);

    wrap.addEventListener('click', onClick);
    wrap.addEventListener('keydown', onKey);
    wrap.addEventListener('scroll', () => requestAnimationFrame(follow), { passive: true });
    // Day names and rain chances stick just right of the row names.
    root.style.setProperty('--fcs-stick', `${labW()}px`);
    mark(o.selectedHour);
    if (keepLeft != null) wrap.scrollLeft = keepLeft; else scrollTo(o.selectedHour);
    requestAnimationFrame(follow);
    fitDays();
  }

  // Rain: one cell over its own 12-hour period, never one per hour.
  function rainRow(label, mid) {
    const per = (o.pop12 ?? o.series?.n?.pop12 ?? []).filter(p => Array.isArray(p) && p.length >= 3 && p[2] != null && Number.isFinite(p[2]));
    const base = Date.parse(o.meta.base);
    const tds = [];
    for (let i = 0; i < cols.length;) {
      const r = cols[i], p = per.find(([a, b]) => r.hr >= a && r.hr < b);
      if (!p) { tds.push(h(`td.fcs-na${mid(i)}${r.past ? '.fcs-past' : ''}`, { 'data-c': i, title: 'No rain chance given for this hour' }, '—')); i++; continue; }
      let j = i; while (j < cols.length && cols[j].hr >= p[0] && cols[j].hr < p[1]) j++;
      const len = p[1] - p[0], a = base + p[0] * HOUR, b = base + p[1] * HOUR, is = issuedWords(issueOf(o.meta, 'pop12', b));
      // Offline, a period whose hours have all gone is greyed like them.
      const gone = cols[j - 1].past;
      tds.push(h(`td.fcs-rain${mid(i)}${gone ? '.fcs-past' : ''}`, { colspan: j - i, 'data-p': `${p[0]}-${p[1]}`, title: `Chance of rain ${Math.round(p[2])}% over the ${len} hours from ${fmtDay(a)} ${fmtTime(a)} to ${fmtDay(b)} ${fmtTime(b)}, ${is}` },
        h('span.fcs-sticky', h('span.fcs-n', `${Math.round(p[2])}%`), ' ', h('span.fcs-ap', `${len} h`)),
        h('span.vh', `, for the ${len} hours from ${fmtDay(a)} ${fmtTime(a)} to ${fmtDay(b)} ${fmtTime(b)}, ${is}`)));
      i = j;
    }
    return h('tr.fcs-rainrow', label, ...tds);
  }

  // ---------- the ribbon of the whole forecast ----------
  function ribbon(chip, br, days) {
    const n = cols.length;
    const bar = h('div.fcs-rib-bar', ...cols.map(r => {
      const rgb = chip && r.wspd != null && br.wind ? chip[Math.min(chip.length - 1, stepOf(r.wspd, br.wind))] : null;
      return h(`i${r.mid ? '.fcs-mid' : ''}${rgb ? '' : '.fcs-none'}`, { style: rgb ? `background:rgb(${rgb.join(',')})` : null });
    }));
    // Each block is one forecast time, as in the table (nothing stretched
    // over the hours between); a day name too long for its day is shortened
    // to its first letter, or left out.
    const names = h('div.fcs-rib-days', { 'aria-hidden': 'true' }, ...days.map(d => h('span', { style: `left:${(d.i / n) * 100}%;width:${(d.n / n) * 100}%`, 'data-day': fmtDay(d.t) }, fmtDay(d.t))));
    frame = h('div.fcs-rib-frame');
    const rib = h('div.fcs-rib', { tabindex: '0', role: 'group', 'aria-label': `The whole forecast, ${days.length} days, coloured by wind. Tap a day to go to it; on a keyboard, use the left and right arrows.` }, bar, names, frame);
    rib.addEventListener('click', e => {
      const b = rib.getBoundingClientRect(), x = Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - b.left) / b.width) * n)));
      const d = [...days].reverse().find(dd => dd.i <= x);
      if (d) scrollToCol(d.i);
    });
    rib.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const cur = firstVisible(), k = days.findIndex((d, q) => cur >= d.i && (q === days.length - 1 || cur < days[q + 1].i));
      const d = days[Math.max(0, Math.min(days.length - 1, k + (e.key === 'ArrowRight' ? 1 : (cur > days[k].i ? 0 : -1))))];
      scrollToCol(d.i);
    });
    return rib;
  }
  const labW = () => table?.querySelector('.fcs-lab')?.getBoundingClientRect().width || 0;
  const colW = () => table?.querySelector('th.fcs-hr')?.getBoundingClientRect().width || 1;
  const firstVisible = () => (wrap ? Math.round(wrap.scrollLeft / colW()) : 0);
  function fitDays() {
    for (const s of root.querySelectorAll('.fcs-rib-days span')) {
      s.textContent = s.dataset.day;
      if (s.scrollWidth > s.clientWidth + 1) s.textContent = s.dataset.day[0];
      if (s.scrollWidth > s.clientWidth + 1) s.textContent = '';
    }
  }
  function follow() {
    if (!wrap || !frame) return;
    const cw = colW(), n = cols.length, seen = Math.max(0, wrap.clientWidth - labW()) / cw;
    const a = Math.max(0, Math.min(n, wrap.scrollLeft / cw)), w = Math.min(n - a, seen);
    frame.style.left = `${(a / n) * 100}%`;
    frame.style.width = `${(w / n) * 100}%`;
  }
  function scrollToCol(i, smooth = false) {
    if (!wrap) return;
    wrap.scrollTo({ left: Math.max(0, i * colW()), behavior: smooth ? 'smooth' : 'auto' });
    requestAnimationFrame(follow);
  }
  // Open at the chosen hour, with a couple of hours before it in view.
  function scrollTo(hr) {
    let i = cols.findIndex(r => r.hr === hr);
    // An hour between two columns (the 3- and 6-hourly stretch): the column before it.
    if (i < 0 && hr != null && cols.length && hr > cols[0].hr) i = cols.reduce((k, r, j) => (r.hr <= hr ? j : k), -1);
    if (i < 0) { const now = o.offline?.now != null ? Date.parse(o.offline.now) || o.offline.now : (o.now ?? Date.now()); i = Math.max(0, cols.findIndex(r => r.t >= now - HOUR)); }
    scrollToCol(Math.max(0, i - 2));
  }
  function mark(hr) {
    if (!table) return;
    table.querySelectorAll('.fcs-sel').forEach(e => e.classList.remove('fcs-sel'));
    table.querySelectorAll('th.fcs-hr button').forEach(b => { b.tabIndex = -1; b.removeAttribute('aria-current'); });
    const i = cols.findIndex(r => r.hr === hr);
    const focusI = i >= 0 ? i : Math.max(0, cols.findIndex(r => !r.past));
    const fb = table.querySelector(`th.fcs-hr[data-c="${focusI}"] button`); if (fb) fb.tabIndex = 0;
    if (i < 0) return;
    table.querySelectorAll(`[data-c="${i}"]`).forEach(e => e.classList.add('fcs-sel'));
    table.querySelector(`th.fcs-hr[data-c="${i}"] button`)?.setAttribute('aria-current', 'true');
  }

  // A tap (or click) on a column picks its hour; scrolling never does.
  function onClick(e) {
    if (e.target.closest('.fcs-lab')) return;
    const hrs = [...table.querySelectorAll('th.fcs-hr')];
    // A key on an hour's button gives that hour; a tap, the column under it.
    const th = e.target.closest('th.fcs-hr') || hrs.find(t => { const b = t.getBoundingClientRect(); return e.clientX >= b.left && e.clientX < b.right; });
    if (!th) return;
    const r = cols[Number(th.dataset.c)];
    o.selectedHour = r.hr;
    mark(r.hr);
    o.onPickHour?.(r.hr);
  }
  function onKey(e) {
    const b = e.target.closest?.('th.fcs-hr button');
    if (!b || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    const all = [...table.querySelectorAll('th.fcs-hr button')], i = all.indexOf(b);
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)));
    b.tabIndex = -1; all[j].tabIndex = 0; all[j].focus({ preventScroll: true });
    const cw = colW(), vis = (wrap.clientWidth - labW()) / cw;
    if (j * cw < wrap.scrollLeft || (j + 1) * cw > wrap.scrollLeft + vis * cw) scrollToCol(Math.max(0, j - Math.floor(vis / 2)));
  }

  // ---------- the sources under the table ----------
  function sources() {
    const L = o.meta.layers, li = [];
    const line = (what, name) => {
      const l = L[name]; if (!l) return;
      if (!l.ok) { li.push(h('li.nr', `${what}: ${l.why || 'not available'}`)); return; }
      const is = l.issued, n = Object.keys(l.earlier || {}).length;
      li.push(h('li', `${what}: ${l.short || l.product || name}, ${is ? `issued ${fmtDay(is)} ${fmtTime(is)}` : l.run ? `${fmtDay(l.run)} ${fmtTime(l.run)} run` : 'issue time not given'}.${n ? ` ${n} of its ${name === 'pop12' ? 'periods' : 'times'} come${n === 1 ? 's' : ''} from an earlier issue.` : ''}`));
    };
    if (o.series?.n) { line('Wind, gust and air', 'wind'); line('Sky', 'sky'); line('Rain chance', 'pop12'); }
    if (o.series?.w) line('Waves', 'waves');
    if (o.series?.c && o.detail === 'detailed') line('Water, current and salinity', 'water');
    return h('ul.sub.fcs-src', ...li);
  }

  if ('ResizeObserver' in window) new ResizeObserver(() => { root.style.setProperty('--fcs-stick', `${labW()}px`); fitDays(); follow(); }).observe(root);
  draw();
  return {
    el: root,
    // The time bar moved: mark its hour, and bring it into view if asked.
    select(hr, { scroll = false } = {}) { o.selectedHour = hr; mark(hr); if (scroll) scrollTo(hr); },
    update(next) { o = { ...o, ...next }; draw(); },
    get columns() { return cols.map(r => r.hr); },
  };
}

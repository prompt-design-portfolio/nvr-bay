// The daily card: 1080 × 1350, black, white and gold, from a fixed template.
// Short forms of the same report lines; nothing on it that is not in the report.
import fs from 'node:fs';
import path from 'node:path';
import { fmtTime } from './time.mjs';
import { isCancel } from '../site/when.js';

const GOLD = '#EBB92A', BLACK = '#0B0B0C', WHITE = '#FFFFFF', GREY = '#B8B8B8';
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text, max) {
  const words = String(text).split(' '), lines = [];
  let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > max) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) lines.push(cur);
  return lines;
}

const f1 = n => (Math.round(n * 10) / 10).toFixed(1);

// The card's short lines for one region.
// Nothing on the card goes out of date during the morning: tides are the
// day's predictions, wind is the Weather Service's forecast in its own
// words, and the water temperature prints its station and time.
export function cardLines(r) {
  const wt = r.stations.find(s => s.readings.water_temperature?.ok);
  const td = r.stations.find(s => s.tide?.ok);
  const w = wt && wt.readings.water_temperature;
  const ev = r.tides_today || [];
  const list = type => ev.filter(e => e.type === type).map(e => fmtTime(new Date(e.at))).join(', ');
  return {
    water: w ? `${f1(w.value)}°F` : 'not reporting',
    waterAt: w ? `${wt.name}, ${fmtTime(new Date(w.at))}` : '',
    highs: td && ev.length ? (list('high') ? `High ${list('high')}` : 'No high tide today') : 'Tides: not reporting',
    lows: td && ev.length ? (list('low') ? `Low ${list('low')}` : 'No low tide today') : '',
    tideAt: td && ev.length ? `tides at ${td.name}` : '',
    wind: r.lines.forecast_wind || 'Wind forecast: not available',
  };
}

export function cardSvg(report, { address = '' } = {}) {
  const parts = [];
  const T = (x, y, s, { size = 32, fill = WHITE, font = 'Inter', weight = 400, anchor = 'start' } = {}) =>
    parts.push(`<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`);
  let y = 110;
  T(72, y, 'NVR BAITS', { size: 30, fill: GOLD, font: 'Unbounded', weight: 600 });
  T(1008, y, report.title.replace('Chesapeake Bay report, ', ''), { size: 30, fill: WHITE, anchor: 'end', weight: 600 });
  y += 78;
  T(72, y, 'CHESAPEAKE BAY REPORT', { size: 54, font: 'Unbounded', weight: 700 });
  y += 40;
  // Advisories, in the Weather Service's own event names.
  if (!report.alerts) {
    parts.push(`<rect x="72" y="${y}" width="936" height="80" rx="14" fill="${GOLD}"/>`);
    T(100, y + 52, 'Advisories could not be read: check weather.gov', { size: 30, fill: BLACK, weight: 700 });
    y += 110;
  } else if (report.alerts.some(a => !isCancel(a))) {
    // A Weather Service cancellation is not a warning in effect.
    const ev = [...new Set(report.alerts.filter(a => !isCancel(a)).map(a => a.event))];
    const lines = wrap(`${ev.join(' · ')} in effect. Check weather.gov.`, 50);
    const h = 30 + lines.length * 44;
    parts.push(`<rect x="72" y="${y}" width="936" height="${h}" rx="14" fill="${GOLD}"/>`);
    lines.forEach((l, i) => T(100, y + 54 + i * 44, l, { size: 32, fill: BLACK, weight: 700 }));
    y += h + 30;
  } else y += 20;
  // Four regions.
  const rowH = report.alerts?.some(a => !isCancel(a)) ? 196 : 210;
  for (const r of report.regions) {
    const c = cardLines(r);
    parts.push(`<line x1="72" y1="${y}" x2="1008" y2="${y}" stroke="#2A2A2D" stroke-width="2"/>`);
    T(72, y + 46, r.name.toUpperCase(), { size: 28, fill: GOLD, font: 'Unbounded', weight: 600 });
    T(72, y + 118, c.water, { size: 68, weight: 700 });
    T(72, y + 150, c.waterAt ? `water at ${c.waterAt}` : '', { size: 22, fill: GREY });
    T(470, y + 88, c.highs, { size: 30, weight: 600 });
    T(470, y + 124, c.lows, { size: 30, weight: 600 });
    T(470, y + 150, c.tideAt, { size: 22, fill: GREY });
    // The forecast wind, the Weather Service's own words, never cut short.
    wrap(c.wind, 76).forEach((l, i) => T(72, y + 184 + i * 26, l, { size: 22 }));
    y += rowH + Math.max(0, wrap(c.wind, 76).length - 1) * 26;
  }
  parts.push(`<line x1="72" y1="${y}" x2="1008" y2="${y}" stroke="#2A2A2D" stroke-width="2"/>`);
  y += 56;
  const seasonLines = [...new Set(report.regions.map(r => r.season.line))];
  for (const l of seasonLines.length === 1 ? seasonLines : report.regions.map(r => `${r.name}: ${r.season.line}`)) {
    for (const w of wrap(l, 58)) { T(72, y, w, { size: 28, weight: 600 }); y += 38; }
  }
  // Footer, fixed to the bottom.
  T(72, 1232, 'Not for navigation. Check the official marine forecast before you go.', { size: 26, fill: GOLD, weight: 600 });
  T(72, 1276, 'Data: NOAA, National Weather Service, USGS.', { size: 22, fill: GREY });
  if (address) T(72, 1306, `Full report and sources: ${address}`, { size: 22, fill: GREY });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="${BLACK}"/>${parts.join('')}</svg>`;
}

export async function renderPng(svg, root) {
  const { Resvg } = await import('@resvg/resvg-js');
  const fonts = ['Unbounded.ttf', 'Inter.ttf'].map(f => path.join(root, 'fonts', f)).filter(f => fs.existsSync(f));
  const r = new Resvg(svg, { font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' }, fitTo: { mode: 'width', value: 1080 } });
  return r.render().asPng();
}

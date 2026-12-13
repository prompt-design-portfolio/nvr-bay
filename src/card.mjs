// The daily card: 1080 × 1350, black, white and gold, from a fixed template.
// Short forms of the same report lines; nothing on it that is not in the report.
import fs from 'node:fs';
import path from 'node:path';
import { fmtTime } from './time.mjs';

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
export function cardLines(r) {
  const wt = r.stations.find(s => s.readings.water_temperature?.ok);
  const wd = r.stations.find(s => s.readings.wind?.ok);
  const td = r.stations.find(s => s.tide?.ok);
  const w = wt && wt.readings.water_temperature;
  const n = td && td.tide.next;
  const v = wd && wd.readings.wind;
  return {
    water: w ? `${f1(w.value)}°F` : 'not reporting',
    waterAt: w ? wt.name : '',
    tide: n ? `${n.type === 'high' ? 'Rising' : 'Falling'} until ${fmtTime(new Date(n.at))}` : 'Tide: not reporting',
    tideAt: n ? td.name : '',
    wind: v ? `Wind ${v.dir ? v.dir + ' ' : ''}${f1(v.speed)} kn${v.gust != null ? `, gusts ${f1(v.gust)}` : ''}` : 'Wind: not reporting',
    windAt: v ? wd.name : '',
  };
}

export function cardSvg(report) {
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
  } else if (report.alerts.length) {
    const ev = [...new Set(report.alerts.map(a => a.event))];
    const lines = wrap(`${ev.join(' · ')} in effect. Check weather.gov.`, 50);
    const h = 30 + lines.length * 44;
    parts.push(`<rect x="72" y="${y}" width="936" height="${h}" rx="14" fill="${GOLD}"/>`);
    lines.forEach((l, i) => T(100, y + 54 + i * 44, l, { size: 32, fill: BLACK, weight: 700 }));
    y += h + 30;
  } else y += 20;
  // Four regions.
  const rowH = report.alerts?.length ? 190 : 205;
  for (const r of report.regions) {
    const c = cardLines(r);
    parts.push(`<line x1="72" y1="${y}" x2="1008" y2="${y}" stroke="#2A2A2D" stroke-width="2"/>`);
    T(72, y + 52, r.name.toUpperCase(), { size: 28, fill: GOLD, font: 'Unbounded', weight: 600 });
    T(72, y + 130, c.water, { size: 72, weight: 700 });
    T(72, y + 168, c.waterAt ? `water at ${c.waterAt}` : '', { size: 24, fill: GREY });
    T(470, y + 100, c.tide, { size: 32, weight: 600 });
    // One station name when tide and wind come from the same station.
    T(470, y + 132, c.tideAt, { size: 24, fill: GREY });
    T(470, y + 172, c.wind + (c.windAt && c.windAt !== c.tideAt ? ` · ${c.windAt}` : ''), { size: 26 });
    y += rowH;
  }
  parts.push(`<line x1="72" y1="${y}" x2="1008" y2="${y}" stroke="#2A2A2D" stroke-width="2"/>`);
  y += 56;
  const seasonLines = [...new Set(report.regions.map(r => r.season.line))];
  for (const l of seasonLines.length === 1 ? seasonLines : report.regions.map(r => `${r.name}: ${r.season.line}`)) {
    for (const w of wrap(l, 58)) { T(72, y, w, { size: 28, weight: 600 }); y += 38; }
  }
  // Footer, fixed to the bottom.
  T(72, 1232, 'Not for navigation. Check the official marine forecast before you go.', { size: 26, fill: GOLD, weight: 600 });
  T(72, 1276, 'Data: NOAA, National Weather Service, USGS. Full report and sources:', { size: 22, fill: GREY });
  T(72, 1306, 'prompt-design-portfolio.github.io/nvr-bay', { size: 22, fill: GREY });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="${BLACK}"/>${parts.join('')}</svg>`;
}

export async function renderPng(svg, root) {
  const { Resvg } = await import('@resvg/resvg-js');
  const fonts = ['Unbounded.ttf', 'Inter.ttf'].map(f => path.join(root, 'fonts', f)).filter(f => fs.existsSync(f));
  const r = new Resvg(svg, { font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' }, fitTo: { mode: 'width', value: 1080 } });
  return r.render().asPng();
}

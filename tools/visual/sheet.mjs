// Contact sheets of measure.mjs screenshots, one per view: the four layer
// states across, a row for each folder and density, every picture scaled
// to the phone's width (390 px). Drawn on a canvas in Chromium, so nothing
// else is needed. Give two folders (before, after) to see them row by row.
//
//   node tools/visual/sheet.mjs --out <dir> <shots-dir> [<shots-dir> ...]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { VIEWS, STATES, PHONE } from './page.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const i = process.argv.indexOf('--out');
const OUT = i > 0 ? path.resolve(process.argv[i + 1]) : null;
const DIRS = process.argv.slice(2).filter((a, k, all) => a !== '--out' && all[k - 1] !== '--out').map(d => path.resolve(d));
if (!OUT || !DIRS.length) { console.error('Usage: node tools/visual/sheet.mjs --out <dir> <shots-dir> [<shots-dir> ...]'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage();
// The pictures are served under one made-up address with the page, so the canvas may read them back.
await page.route('http://sheet.local/**', r => {
  const [, d, f] = /^\/(\d+)\/(.+)$/.exec(new URL(r.request().url()).pathname) || [];
  const file = d != null && path.join(DIRS[+d], path.basename(f));
  if (file && fs.existsSync(file)) return r.fulfill({ contentType: 'image/png', body: fs.readFileSync(file) });
  return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>sheet</title>' });
});
await page.goto('http://sheet.local/');
for (const v of VIEWS) {
  // One row for each folder and density that has this view.
  const rows = DIRS.flatMap((dir, d) => [...new Set(fs.readdirSync(dir).map(f => new RegExp(`^shot-${v.id}-[a-z]+-(\\d)x\\.png$`).exec(f)?.[1]).filter(Boolean))].sort()
    .map(dpr => ({ label: DIRS.length > 1 ? `${path.basename(dir)} · ` : '', cells: STATES.map(s => ({ src: `/${d}/shot-${v.id}-${s.id}-${dpr}x.png`, text: `${v.name}: ${s.name} · ${dpr}x`, ok: fs.existsSync(path.join(dir, `shot-${v.id}-${s.id}-${dpr}x.png`)) })) })));
  if (!rows.length) continue;
  const jpg = await page.evaluate(async ({ rows, W, H, n }) => {
    const pad = 6, head = 26, c = document.createElement('canvas');
    c.width = pad + n * (W + pad); c.height = pad + rows.length * (H + head + pad);
    const g = c.getContext('2d'); g.fillStyle = '#141414'; g.fillRect(0, 0, c.width, c.height);
    g.font = 'bold 15px sans-serif'; g.textBaseline = 'top';
    for (const [r, row] of rows.entries()) for (const [k, cell] of row.cells.entries()) {
      const x = pad + k * (W + pad), y = pad + r * (H + head + pad);
      g.fillStyle = '#f0f0f0'; g.fillText(row.label + cell.text, x, y + 4, W);
      if (!cell.ok) continue;
      const img = new Image(); img.src = cell.src; await img.decode();
      g.drawImage(img, x, y + head, W, (img.height * W) / img.width);
    }
    return c.toDataURL('image/jpeg', 0.82);
  }, { rows, W: PHONE.width, H: PHONE.height, n: STATES.length }).catch(e => { throw new Error(`${v.id}: ${e.message}`); });
  const file = path.join(OUT, `sheet-${v.id}.jpg`);
  fs.writeFileSync(file, Buffer.from(jpg.split(',')[1], 'base64'));
  console.log('sheet', file, `${rows.length} row(s)`);
}
await browser.close();

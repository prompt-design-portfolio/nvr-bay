// The seafloor's colours (seafloor Stage 2, part P8; tools/relief/README.md C5.13):
// gold stays the fishing heat's alone, and the forecast wash still reads over the
// seafloor. Runs in CI with no Python: the colours come from tools/relief/build.json
// once a build has written it (its range), and until then from the settings in
// config.json through option A's formula (tools/relief/compose.py,
// prototype/compose.py option_a_even), worked out here in floats over its whole range.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CFG = JSON.parse(read('tools/relief/config.json'));
const BUILD = fs.existsSync(path.join(ROOT, 'tools/relief/build.json')) ? JSON.parse(read('tools/relief/build.json')) : null;
const FJS = read('site/map/forecast.js');
const WASH = JSON.parse(/const WASH = (\[\[[^;]+\]\]);/.exec(FJS)[1]);
const WASH_ALPHA = Number(/const WASH_ALPHA = ([\d.]+);/.exec(FJS)[1]);
// The charted-depth navies the seafloor lies over (deep4 and deep5 in map.js).
const NAVY = /'fill-color': \['step', \['to-number', \['get', 'DRVAL1'\], 0\], '(#[0-9a-f]{6})', [\d.]+, '(#[0-9a-f]{6})', [\d.]+, '(#[0-9a-f]{6})'\]/.exec(read('site/map/map.js'));
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

// ---------- Option A in floats (the reference compose.py's tables stay within a level of) ----------
const toLin = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = c => (c <= 0.0031308 ? Math.max(c, 0) * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
function ramp(d) {
  const { ramp_m: m, ramp_hex: h } = CFG.colour;
  d = Math.min(Math.max(d, m[0]), m[m.length - 1]);
  let i = 0; while (i < m.length - 2 && d > m[i + 1]) i++;
  const t = (d - m[i]) / (m[i + 1] - m[i]), a = hex(h[i]), b = hex(h[i + 1]);
  return a.map((v, k) => (v + t * (b[k] - v)) / 255);
}
function shoulder(v) {
  const s = CFG.colour.shoulder;
  return v <= s || s >= 1 ? v : s + (1 - s) * (1 - Math.exp(-(v - s) / (1 - s)));
}
// depth d (m), shade S (1 = flat and unshadowed), shore visibility vis (0 to 1)
function optionA(d, S, vis) {
  const { mode, keep, floor } = CFG.shore;
  const f = mode === 'even' ? 1 - keep * (1 - vis) * (1 - floor) : 1;
  return ramp(d).map(c => Math.min(255, Math.max(0, Math.floor(toSrgb(shoulder(toLin(c) * S * f)) * 255 + 0.5))));
}
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// Every colour option A gives at full water, once each: depth every 0.25 m to
// bundle.depth_max_m, shade every 0.02 to bundle.shade_max, shore visibility in quarters.
// The hardest case for the forecast is a mid colour, not an end of the range.
function optionAColours() {
  const { depth_max_m, shade_max } = CFG.bundle;
  const seen = new Map();
  for (let i = 0; i * 0.25 <= depth_max_m + 1e-9; i++) {
    for (let j = 0; j * 0.02 <= shade_max + 1e-9; j++) {
      for (const v of [0, 0.25, 0.5, 0.75, 1]) { const c = optionA(i * 0.25, j * 0.02, v); seen.set(c.join(), c); }
    }
  }
  return [...seen.values()];
}
// Luminance as compose.py extremes() ranks colours (integer Rec. 709 weights).
const lum8 = ([r, g, b]) => 2126 * r + 7152 * g + 722 * b;

// The colours the seafloor can show at full water. From the build when there is one:
// its darkest and lightest, and every option A colour whose luminance lies between
// them (build.json keeps only the two ends). Else every option A colour from
// config.json. Option B draws black and white.
function palette(build = BUILD) {
  const option = build?.palette?.option ?? CFG.option;
  if (option === 'B') return { from: 'option B: black and white', colours: [[0, 0, 0], [255, 255, 255]] };
  const all = optionAColours();
  const ends = build?.palette?.extremes;
  if (ends) {
    const [lo, hi] = ends.map(lum8);
    return { from: 'tools/relief/build.json: its two ends and the option A colours between them', colours: [...ends, ...all.filter(c => lum8(c) >= lo && lum8(c) <= hi)] };
  }
  return { from: 'config.json: every option A colour', colours: all };
}
const PALETTE = palette();

test('gold stays the heat\'s alone: every option A colour has b >= g >= r', () => {
  const { depth_max_m, shade_max } = CFG.bundle;
  let n = 0;
  for (let d = 0; d <= depth_max_m; d += 0.25) {
    for (let S = 0; S <= shade_max + 1e-9; S += 0.01) {
      for (let v = 0; v <= 1 + 1e-9; v += 0.125) {
        const [r, g, b] = optionA(d, S, v); n++;
        assert.ok(b >= g && g >= r, `depth ${d} m, shade ${S.toFixed(2)}, vis ${v}: ${[r, g, b]}`);
      }
    }
  }
  assert.ok(n > 100000);
  // A pixel whose three shades differ is held to b >= g >= r by compose.py itself
  // (so no average down the zoom pyramid can turn gold either).
  const py = read('tools/relief/compose.py');
  assert.match(py, /g = np\.minimum\(rgb\[\.\.\., 1\], rgb\[\.\.\., 2\]\); r = np\.minimum\(rgb\[\.\.\., 0\], g\)/);
  assert.match(py, /np\.minimum\(b\[\.\.\., 0\], b\[\.\.\., 1\]\) > b\[\.\.\., 2\]/, 'every tile is read back and checked for gold');
  for (const c of PALETTE.colours) assert.ok(c[2] >= c[1] && c[1] >= c[0], `${c} is no gold`);
  if (BUILD?.palette?.option === 'B' || CFG.option === 'B') for (const c of PALETTE.colours) assert.ok(c[0] === c[1] && c[1] === c[2], `option B is grey: ${c}`);
});

test('option A at the ramp stops is Stage 1\'s look: the ramp colour where shade and shore are neutral', () => {
  CFG.colour.ramp_m.forEach((d, i) => {
    const want = hex(CFG.colour.ramp_hex[i]), got = optionA(d, 1, 1);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(got[k] - want[k]) <= 1, `${d} m: ${got} for ${want}`);
  });
  const dark = optionA(3.5, 1, 0), light = optionA(3.5, 1, 1);
  assert.ok(lum(dark) < lum(light), 'the shore shadow darkens');
  const f0 = 1 - CFG.shore.keep * (1 - CFG.shore.floor);
  assert.ok(f0 > 0.5 && f0 < 0.7, `the full even shore shadow keeps ${f0.toFixed(4)} of the light (keep 0.55, floor 0.25: 0.5875)`);
});

test('the forecast wash still reads over the seafloor at its dim (CIEDE2000)', t => {
  assert.ok(NAVY, 'the chart navies are in map.js');
  const backs = [[0, 0, 0], ...NAVY.slice(1).map(hex)];
  const min = CFG.gates.legibility_min_de, dim = CFG.under_forecast;
  const { from, colours } = PALETTE;
  if (!BUILD && CFG.option !== 'B') assert.ok(colours.length > 1000, `option A sweeps its whole range (${colours.length} colours)`);
  const labs = new Map();
  const labOf = c => { const k = (c[0] << 16) | (c[1] << 8) | c[2]; let v = labs.get(k); if (!v) labs.set(k, v = lab(c)); return v; };
  // The map draws the seafloor at `o` over the navy, then the wash at WASH_ALPHA
  // over that (blendFunc ONE, ONE_MINUS_SRC_ALPHA; 8 bits after each). worst(o) is the
  // pair of neighbouring wash steps that come closest, over every seafloor colour and navy.
  const worst = o => {
    const under = new Map();
    for (const bg of backs) {
      for (const sea of colours) {
        const u = bg.map((v, k) => Math.round(o * sea[k] + (1 - o) * v)), key = u.join();
        if (!under.has(key)) under.set(key, { u, sea, bg });
      }
    }
    let w = { de: Infinity };
    for (const { u, sea, bg } of under.values()) {
      const fin = WASH.map(c => c.map((v, k) => Math.round(WASH_ALPHA * v + (1 - WASH_ALPHA) * u[k])));
      for (let i = 1; i < fin.length; i++) {
        const de = ciede2000(labOf(fin[i - 1]), labOf(fin[i]));
        if (de < w.de) w = { de, sea, bg, step: i };
      }
    }
    return w;
  };
  let best = 0;
  for (let i = 0; i <= 100; i++) { if (worst(i / 100).de >= min) best = i / 100; else break; }
  const at = worst(dim);
  t.diagnostic(`${colours.length} seafloor colours (${from}); at ${dim} the closest neighbouring wash steps are ${at.de.toFixed(2)} apart (need ${min}), over seafloor ${at.sea} on ${at.bg}, wash steps ${at.step} and ${at.step + 1}; the highest dim that passes is ${best.toFixed(2)}`);
  assert.ok(worst(0).de >= min, 'the wash reads over the chart today');
  assert.ok(at.de >= min, `at under_forecast ${dim} neighbouring wash steps fall to ${at.de.toFixed(2)} apart over ${at.sea} (need ${min})`);
  assert.ok(best >= dim);
});

test('a build\'s palette is checked over its whole range, not only its two ends', () => {
  const ends = [[6, 21, 42], [95, 166, 196]];
  const { colours } = palette({ palette: { option: 'A', extremes: ends } });
  assert.deepEqual(colours.slice(0, 2), ends);
  assert.ok(colours.length > 100, `${colours.length} colours`);
  for (const c of colours) assert.ok(lum8(c) >= lum8(ends[0]) && lum8(c) <= lum8(ends[1]), `${c} lies between the ends`);
  assert.deepEqual(palette({ palette: { option: 'B', extremes: null } }).colours, [[0, 0, 0], [255, 255, 255]]);
  assert.ok(palette(null).colours.length > colours.length);
});

test('the colour settings the test reads are the ones compose uses', () => {
  assert.equal(WASH.length, 6); assert.equal(WASH_ALPHA, 0.65);
  assert.deepEqual(NAVY.slice(1), ['#1f4a6e', '#173a59', '#0e2740']);
  assert.equal(CFG.colour.ramp_m.length, CFG.colour.ramp_hex.length);
  assert.ok(CFG.bundle.depth_max_m >= CFG.colour.ramp_m.at(-1));
  assert.equal(CFG.gates.legibility_min_de, 8.4);
});

// ---------- CIEDE2000 (Sharma, Wu and Dalal 2005), as tests/fctable.browser.mjs ----------
function lab([r, g, b]) {
  const f = x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const k = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * k(Y) - 16, 500 * (k(X) - k(Y)), 200 * (k(Y) - k(Z))];
}
function ciede2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G), C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hp = (b, a) => { if (a === 0 && b === 0) return 0; const x = Math.atan2(b, a) / rad; return x < 0 ? x + 360 : x; };
  const h1 = hp(b1, a1p), h2 = hp(b2, a2p);
  const dL = L2 - L1, dC = C2p - C1p;
  let dh = 0; if (C1p * C2p !== 0) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lm = (L1 + L2) / 2, Cmp = (C1p + C2p) / 2;
  let hm = h1 + h2; if (C1p * C2p !== 0) { if (Math.abs(h1 - h2) > 180) hm = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2; else hm = (h1 + h2) / 2; }
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dT = 30 * Math.exp(-(((hm - 275) / 25) ** 2)), Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2), SC = 1 + 0.045 * Cmp, SH = 1 + 0.015 * Cmp * T, RT = -Math.sin(2 * dT * rad) * Rc;
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

// The seafloor's colours (seafloor Stage 2, part P8; tools/relief/README.md C5.13):
// gold stays the fishing heat's alone, and the forecast wash still reads over the
// seafloor. Runs in CI with no Python: the colours come from tools/relief/build.json
// once a build has written it, and until then from the settings in config.json
// through option A's formula (tools/relief/compose.py, prototype/compose.py
// option_a_even), worked out here in floats.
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

// The darkest and lightest colours the seafloor can show at full water: from the
// build when there is one, else the ends of option A's range (no light at all, and
// the shallowest blue at the brightest shade the bundle keeps, bundle.shade_max).
function extremes() {
  if (BUILD?.palette?.extremes) return { from: 'tools/relief/build.json', colours: BUILD.palette.extremes };
  if (CFG.option === 'B') return { from: 'config.json (option B: black and white)', colours: [[0, 0, 0], [255, 255, 255]] };
  return { from: 'config.json (the ends of option A)', colours: [optionA(CFG.bundle.depth_max_m, 0, 0), optionA(0, CFG.bundle.shade_max, 1)] };
}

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
  for (const c of extremes().colours) assert.ok(c[2] >= c[1] && c[1] >= c[0], `${c} is no gold`);
  if (BUILD?.palette?.option === 'B' || CFG.option === 'B') for (const c of extremes().colours) assert.ok(c[0] === c[1] && c[1] === c[2], `option B is grey: ${c}`);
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
  const { from, colours } = extremes();
  // The map draws the seafloor at `o` over the navy, then the wash at WASH_ALPHA
  // over that (blendFunc ONE, ONE_MINUS_SRC_ALPHA; 8 bits after each).
  const worst = o => {
    let w = Infinity;
    for (const bg of backs) {
      for (const sea of colours) {
        const under = bg.map((v, k) => Math.round(o * sea[k] + (1 - o) * v));
        const fin = WASH.map(c => c.map((v, k) => Math.round(WASH_ALPHA * v + (1 - WASH_ALPHA) * under[k])));
        for (let i = 1; i < fin.length; i++) w = Math.min(w, ciede2000(lab(fin[i - 1]), lab(fin[i])));
      }
    }
    return w;
  };
  let best = 0;
  for (let o = 0; o <= 1.0001; o += 0.01) { if (worst(o) >= min) best = o; else break; }
  t.diagnostic(`colours from ${from}: ${JSON.stringify(colours)}; at ${dim} the closest neighbouring wash steps are ${worst(dim).toFixed(2)} apart (need ${min}); the highest dim that passes is ${best.toFixed(2)}`);
  assert.ok(worst(0) >= min, 'the wash reads over the chart today');
  assert.ok(worst(dim) >= min, `at under_forecast ${dim} neighbouring wash steps fall to ${worst(dim).toFixed(2)} apart (need ${min})`);
  assert.ok(best >= dim);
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

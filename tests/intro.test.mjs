// The first load's outline (site/map/intro.js): placed before the map exists
// with MapLibre's own sums for the opening view, so it sits exactly where the
// map then draws the water.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openingCamera, constrain, placeBox, INTRO } from '../site/map/intro.js';
import { WATER_FILL } from '../site/map/water.js';

const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} against ${b}`);

test('the opening view of a 390 x 744 phone map is MapLibre 5.24.1\'s own', () => {
  // Measured in Chromium (map.getZoom() and map.project of the fill's
  // corners) on Maryland's first view, fitted with 10 px of padding.
  const cam = openingCamera({ W: 390, H: 744, bounds: [[-77.35, 37.9], [-75.85, 39.62]], padding: 10, maxBounds: [[-78.2, 37.4], [-75.0, 40.1]] });
  near(cam.z, 7.438272056124816, 1e-9, 'zoom');
  const b = placeBox(cam, 390, 744, WATER_FILL.coordinates);
  near(b.left, -199.667, 0.001, 'left'); near(b.top, -67.441, 0.001, 'top');
  near(b.width, 789.333, 0.001, 'width'); near(b.height, 880.410, 0.001, 'height');
});

test('a saved view opens at its own centre and zoom', () => {
  const cam = openingCamera({ W: 390, H: 744, center: [-76.4, 38.9], zoom: 8.5, maxBounds: [[-78.2, 37.4], [-75.0, 40.1]] });
  near(cam.z, 8.5, 1e-12, 'zoom');
  const b = placeBox(cam, 390, 744, [[-76.4, 38.9], [-76.4, 38.9], [-76.4, 38.9], [-76.4, 38.9]]);
  near(b.left, 195, 1e-6, 'centre x'); near(b.top, 372, 1e-6, 'centre y');
});

test('constrain: a view larger than the limits zooms in; a view past an edge comes back inside', () => {
  const mb = [[-78.2, 37.4], [-75.0, 40.1]];
  const wide = constrain(0.28, 0.38, 6.5, 3000, 744, mb);
  assert.ok(wide.z > 6.5, 'zoomed in to fill the width');
  const past = constrain(0.2, 0.38, 9, 390, 744, mb);
  const ws = INTRO.tile * 2 ** 9, west = (mb[0][0] + 180) / 360;
  near(past.cx * ws - 195, west * ws, 1e-6, 'the west edge of the view sits on the limit');
  assert.equal(constrain(0.287, 0.383, 20, 390, 744, mb).z, 15.5, 'never past the map\'s top zoom');
});

test('no camera when the map is too small to fit', () => {
  assert.equal(openingCamera({ W: 15, H: 744, bounds: [[-77.35, 37.9], [-75.85, 39.62]], padding: 10 }), null);
});

// The outline pictures (tools/build-outline.py): each a quarter of its
// group's fill each way, so the page can give it the fill's corners, and
// small. `python3 tools/build-outline.py --check` checks their pixels.
test('each outline picture is a quarter of its fill and stays small', async () => {
  const { readFileSync, statSync } = await import('node:fs');
  const size = f => { const b = readFileSync(new URL(`../site/map/${f}`, import.meta.url)); assert.equal(b.toString('latin1', 12, 16), 'IHDR', f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  for (const g of ['', '-va']) {
    const [fw, fh] = size(`water-fill${g}.png`), [ow, oh] = size(`water-outline${g}.png`);
    assert.equal(ow, Math.ceil(fw / 4), `water-outline${g}.png width`); assert.equal(oh, Math.ceil(fh / 4), `water-outline${g}.png height`);
    assert.ok(statSync(new URL(`../site/map/water-outline${g}.png`, import.meta.url)).size < 16 * 1024, `water-outline${g}.png under 16 KB`);
  }
});

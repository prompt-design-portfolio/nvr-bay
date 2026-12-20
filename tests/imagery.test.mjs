// The satellite picture's paint on each combination of the tier's flags
// (site/map/imagery.js). The grade and the fade are separate flags, so either
// can be switched off alone, and reduced motion always means no fade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImagery, STANDARD_PAINT, GRADE } from '../site/map/imagery.js';

const stub = flags => ({ on: name => !!flags[name], onChange() {}, settled: () => Promise.resolve() });
const paint = (flags, reduced) => createImagery({ getMap: () => null, quality: stub(flags), reduced: () => reduced, dpr: () => 2 }).layer(true).paint;

test('Standard (every flag off): exactly the paint from before the upgrade, also with reduced motion', () => {
  assert.deepEqual(paint({}, false), { ...STANDARD_PAINT });
  assert.deepEqual(paint({}, true), { ...STANDARD_PAINT });
});

test('grade off, fade on: the standard look, with no fade for reduced motion', () => {
  const look = { 'raster-saturation': -0.15, 'raster-brightness-max': 0.92 };
  assert.deepEqual(paint({ fade: true, hd: true }, true), { ...look, 'raster-fade-duration': 0 });
  assert.deepEqual(paint({ fade: true, hd: true }, false), { ...look, 'raster-fade-duration': 150 });
});

test('grade on, fade off: the grade, with the standard fade', () => {
  assert.deepEqual(paint({ grade: true }, true), { ...GRADE, 'raster-fade-duration': STANDARD_PAINT['raster-fade-duration'] });
});

test('High (every flag on): the grade, and no fade for reduced motion', () => {
  const all = { grade: true, fade: true, hd: true, underlay: true };
  assert.deepEqual(paint(all, false), { ...GRADE, 'raster-fade-duration': 150 });
  assert.deepEqual(paint(all, true), { ...GRADE, 'raster-fade-duration': 0 });
});

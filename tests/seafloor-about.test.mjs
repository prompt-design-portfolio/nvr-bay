// The sculpted seafloor's credit (owners: credits on the About page, not on the
// map): its own paragraph in the About page's Licences card, beside the depth
// shading's. It names BlueTopo and NOAA Office of Coast Survey, every survey
// provider under CC BY 4.0 with the licence linked, what NVR changed (with the
// height exaggeration the build used), and that it is relative depth from
// NAVD88, not for navigation or measurement, with no depth figure.
//
// The build writes tools/relief/sources.json and tools/relief/build.json when
// the seafloor is published (tools/relief/README.md, C7). Until then the
// providers are checked against tools/depth/sources.json (the same BlueTopo
// tiles) and the exaggeration against tools/relief/config.json, and the test
// says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const at = p => path.join(ROOT, p);
const json = p => JSON.parse(fs.readFileSync(at(p), 'utf8'));
const about = fs.readFileSync(at('site/map/about.html'), 'utf8');

// The paragraph as HTML, and as the text a visitor reads.
const html = about.match(/<p id="seafloor-credit">([\s\S]*?)<\/p>/)?.[1] ?? '';
const text = html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const links = [...html.matchAll(/<a href="([^"]+)"[^>]*>/g)].map(m => m[1]);

// The build's records, or what stands for them until the seafloor is published.
const SOURCES = 'tools/relief/sources.json', BUILD = 'tools/relief/build.json';
const sources = () => (fs.existsSync(at(SOURCES)) ? { from: SOURCES, rec: json(SOURCES) } : { from: 'tools/depth/sources.json', rec: json('tools/depth/sources.json') });

test('the seafloor has its own credit in the About page\'s Licences card, after the depth shading\'s', () => {
  assert.ok(text, 'about.html has <p id="seafloor-credit">');
  const card = about.match(/<h2>Licences<\/h2>([\s\S]*?)<\/section>/)?.[1] ?? '';
  const depthAt = card.indexOf('<p>Water depth shading:'), seaAt = card.indexOf('<p id="seafloor-credit">');
  assert.ok(depthAt >= 0 && seaAt > depthAt, 'in the Licences card, after the depth shading');
  assert.ok(seaAt < card.indexOf('Map drawn with MapLibre'), 'with the other map sources, before the software credits');
  assert.equal((about.match(/id="seafloor-credit"/g) || []).length, 1, 'once');
});

test('it names BlueTopo and NOAA Office of Coast Survey, says not for navigation, and gives relative depth from NAVD88', () => {
  assert.match(text, /^Seafloor relief: NOAA Office of Coast Survey, BlueTopo \(National Bathymetric Source\)\./);
  assert.ok(links.includes('https://nauticalcharts.noaa.gov/data/bluetopo.html'), 'BlueTopo is linked');
  assert.match(text, /relative depth only, measured from NAVD88, not chart datum/);
  assert.match(text, /not for navigation or measurement/i);
  // What NVR changed (C7 `changes`): gaps filled, coarse surveys smoothed,
  // stripes reduced, heights exaggerated, lit in Blender, coloured, tiled.
  for (const w of [/filled its gaps/, /smoothed the coarser surveys/, /reduced the stripes/, /exaggerated the heights \d+ times/, /lit it with one sun in Blender/, /coloured it/, /cut it into map tiles/]) assert.match(text, w);
});

test('every licence is one the build allows, and every provider under CC BY 4.0 is credited with the licence linked', t => {
  const { from, rec } = sources();
  if (from !== SOURCES) t.diagnostic(`${SOURCES} is not built yet: providers checked against ${from} (the same BlueTopo tiles)`);
  let free = 0, cc = 0;
  for (const l of rec.licences) {
    if (l.licence === 'cc0-1.0') { free += l.share_of_cells; continue; }
    if (l.licence === 'none given') {
      // blank_licence ocs_only: only Coast Survey's own surveys (U.S. Government work).
      for (const p of l.providers) assert.match(p.provider, /NOAA\/NOS\/OCS|Office of Coast Survey/, `${p.provider}: a survey with no licence named must be Coast Survey's own`);
      free += l.share_of_cells; continue;
    }
    assert.equal(l.licence, 'cc-by-4.0', `licence ${l.licence} is not one the build allows`);
    cc += l.share_of_cells;
    assert.ok(links.includes('https://creativecommons.org/licenses/by/4.0/'), 'the CC BY 4.0 licence is linked');
    assert.match(text, /Creative Commons Attribution 4\.0 licence/);
    for (const p of l.providers) assert.ok(text.includes(p.provider), `the seafloor's credit does not name ${p.provider}`);
  }
  // "Almost all of it is public domain; a small part ... under CC BY".
  assert.match(text, /Almost all of it is public domain; a small part comes from surveys by /);
  assert.ok(free > 0.95 && cc < 0.05, `public domain ${free}, CC BY ${cc}`);
});

test('the exaggeration it states is the one the build used', t => {
  const n = Number(text.match(/exaggerated the heights (\d+(?:\.\d+)?) times/)?.[1]);
  assert.equal(n, json('tools/relief/config.json').relief.exag, 'config.json relief.exag');
  if (fs.existsSync(at(BUILD))) assert.equal(n, json(BUILD).settings.relief.exag, 'build.json settings.relief.exag');
  else t.diagnostic(`${BUILD} is not built yet: checked against tools/relief/config.json`);
  if (fs.existsSync(at(SOURCES))) assert.equal(n, json(SOURCES).settings.relief.exag, 'sources.json settings.relief.exag');
});

test('no depth figure: the only numbers are the exaggeration, NAVD88 and the licence\'s version', () => {
  assert.doesNotMatch(text, /\d\s*(m|ft|metres|meters|feet|fathoms?)\b/i);
  const left = text.replace(/NAVD88/g, '').replace(/Attribution 4\.0/g, '').replace(/exaggerated the heights \d+ times/, '');
  assert.doesNotMatch(left, /\d/, `a number in the seafloor's credit: ${left}`);
  assert.match(text, /with no depth numbers/);
});

test('the map itself shows no credit: no attribution control, and nothing of BlueTopo on the map page', () => {
  assert.match(fs.readFileSync(at('site/map/map.js'), 'utf8'), /attributionControl: false/);
  assert.doesNotMatch(fs.readFileSync(at('site/map/index.html'), 'utf8'), /BlueTopo|Office of Coast Survey/);
});

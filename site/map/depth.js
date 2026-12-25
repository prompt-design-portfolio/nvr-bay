// Depth-shaded water on the high tier (quality.js flag 'depth'), from
// NOAA Office of Coast Survey BlueTopo, built into our own tiles by
// tools/depth/build-depth.py (site/map/depth.pmtiles, hosted with the site).
//
// The tiles hold depth in metres (0.25 m steps) only where the charts have
// water, and stop short of the shore by a pixel or two, so the colour never
// reaches land. It is drawn over the chart's own water (deep4/deep5 and the
// navy fill) and under the chart's depth contour lines, the forecast colour,
// the land, the shore lines, the names, the heat and the spots, so near the
// shore the chart's water shows, the contours read as on the standard tier,
// and gold stays the heat's alone. A group whose charts come onto the map
// later puts its water and contours among the others', so the order is kept
// each time the style changes. On the Map background it is hidden; on
// Satellite and Dark it shows. The standard tier never loads it.
//
// The colours run from the chart's own shallow blue (#1f4a6e) through its
// middle and deep blues (#173a59, #0e2740) to two deeper navies in the
// channels: the same blue family as before, never near the heat's gold or
// the forecast's colours. Relative depth only, with no numbers: BlueTopo is
// on NAVD88, not chart datum, and is not for navigation.
//
// If the file fails to load, the depth is taken away and not tried again on
// this visit: the chart's water under it is the map as on the standard tier.
// A single tile that fails leaves that square to the chart's water.
export const DEPTH_SOURCE = 'depth';
export const DEPTH_LAYER = 'depth';
// How the tiles store depth (tools/depth/build-depth.py): red x 0.25 m.
export const DEPTH_ENCODING = Object.freeze({ encoding: 'custom', redFactor: 0.25, greenFactor: 64, blueFactor: 16384, baseShift: 0 });
export const DEPTH_ATTRIBUTION = 'Depth: NOAA Office of Coast Survey BlueTopo · Not for navigation';
// Depth in metres to colour. 0 and 63.75 are "nothing here": see-through.
// The build stores real depth up to 60 m, and a pixel with nothing beside
// deep water as 63.75 (beside shallow water as 0), so the blend between a
// drawn pixel and an empty one runs through colours of that depth or deeper,
// never the shallow blues (tools/depth/build-depth.py, section 6).
export const DEPTH_RAMP = Object.freeze([
  0, 'rgba(31,74,110,0)',
  0.25, '#1f4a6e',
  1.75, '#1f4a6e',
  3.5, '#173a59',
  7, '#0e2740',
  14, '#0b2037',
  28, '#08192c',
  60, '#08192c',
  63.75, 'rgba(8,25,44,0)',
]);
export const DEPTH_FADE_MS = 400;

export function createDepth({ getMap, quality, url, bounds, reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches }) {
  let state = 'off', base = 'sat'; // off | adding | shown | dropping | failed
  const map = () => getMap();
  const want = () => quality.on('depth');
  // Over all the groups' chart water, under the forecast colour and the land.
  // getLayersOrder, not getStyle: the style MapLibre gives back leaves out
  // custom layers, and the forecast colour (fc-gl) is one, so the depth went
  // over it and hid it.
  const before = () => map().getLayersOrder().find(id => id === 'fc-gl' || /^land4(-|$)/.test(id));
  // Then just over the last group's chart water, with every group's contour
  // lines straight after it. Moves only what is out of place, so it settles.
  function place() {
    const m = map(); if (!m?.getLayer(DEPTH_LAYER)) return;
    let ids = m.getLayersOrder();
    const lastWater = Math.max(...ids.map((x, i) => (/^deep[45](-|$)/.test(x) ? i : -1)));
    if (lastWater > ids.indexOf(DEPTH_LAYER)) { m.moveLayer(DEPTH_LAYER, ids[lastWater + 1]); ids = m.getLayersOrder(); }
    const after = ids.slice(ids.indexOf(DEPTH_LAYER) + 1).find(x => x !== 'seafloor'); // the seafloor (seafloor.js) stays just over the depth
    for (const c of ids.filter((x, i) => /^contour(-|$)/.test(x) && i < ids.indexOf(DEPTH_LAYER))) m.moveLayer(c, after);
  }
  const vis = () => (base === 'topo' ? 'none' : 'visible');

  function add() {
    const m = map(); if (state !== 'off' || !want() || !m) return;
    state = 'adding';
    if (!m.getSource(DEPTH_SOURCE)) m.addSource(DEPTH_SOURCE, { type: 'raster-dem', url, tileSize: 512, ...DEPTH_ENCODING, attribution: DEPTH_ATTRIBUTION, ...(bounds ? { bounds } : {}) });
    m.addLayer({ id: DEPTH_LAYER, type: 'color-relief', source: DEPTH_SOURCE, layout: { visibility: vis() },
      paint: { 'color-relief-color': ['interpolate', ['linear'], ['elevation'], ...DEPTH_RAMP], 'color-relief-opacity': 0 } }, before());
    place();
    // Once its tiles for the view are in, fade it in.
    const stop = () => { m.off('idle', ready); m.off('sourcedata', onData); };
    const ready = () => {
      if (state !== 'adding' || !m.getLayer(DEPTH_LAYER)) return stop();
      if (base !== 'topo' && !m.isSourceLoaded(DEPTH_SOURCE)) return;
      stop();
      const ms = reduced() ? 0 : DEPTH_FADE_MS;
      m.setPaintProperty(DEPTH_LAYER, 'color-relief-opacity-transition', { duration: ms, delay: 0 });
      m.setPaintProperty(DEPTH_LAYER, 'color-relief-opacity', 1);
      setTimeout(() => { if (state === 'adding') state = 'shown'; }, ms + 50);
    };
    const onData = e => { if (e.sourceId === DEPTH_SOURCE && e.isSourceLoaded) ready(); };
    m.on('sourcedata', onData); m.on('idle', ready);
  }

  // Back to the chart's own water: fade the depth out, then take it away.
  function drop() {
    const m = map(); if (state === 'off' || state === 'dropping' || state === 'failed' || !m) return;
    state = 'dropping';
    const gone = () => {
      if (m.getLayer(DEPTH_LAYER)) m.removeLayer(DEPTH_LAYER);
      if (m.getSource(DEPTH_SOURCE)) m.removeSource(DEPTH_SOURCE);
      state = 'off';
    };
    if (!m.getLayer(DEPTH_LAYER)) return gone();
    const ms = reduced() || base === 'topo' ? 0 : DEPTH_FADE_MS;
    m.setPaintProperty(DEPTH_LAYER, 'color-relief-opacity-transition', { duration: ms, delay: 0 });
    m.setPaintProperty(DEPTH_LAYER, 'color-relief-opacity', 0);
    setTimeout(gone, ms + 50);
  }

  // MapLibre counts a source whose file failed as loaded: without this the
  // depth would read as shown with nothing drawn.
  function onError(e) {
    if (e?.sourceId !== DEPTH_SOURCE || e.tile || state === 'off' || state === 'failed') return;
    const m = map();
    if (m?.getLayer(DEPTH_LAYER)) m.removeLayer(DEPTH_LAYER);
    if (m?.getSource(DEPTH_SOURCE)) m.removeSource(DEPTH_SOURCE);
    state = 'failed';
  }

  quality.onChange(() => { if (!want()) drop(); });

  return {
    applyBase(b) { base = b; const m = map(); if (m?.getLayer(DEPTH_LAYER)) m.setLayoutProperty(DEPTH_LAYER, 'visibility', vis()); },
    // After the first view has loaded, once the tier is settled.
    start() { const m = map(); m.on('error', onError); m.on('styledata', place); m.once('idle', () => quality.settled().then(() => { if (want()) add(); })); },
    // For tests.
    state: () => ({ state, base, want: want() }),
  };
}

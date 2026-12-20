// A crisp shoreline over the satellite picture on the high tier (quality.js
// flag 'shore'), from tools/depth/build-shore.py.
//
// Over the satellite picture, water outside the fine (band 5) charts is the
// navy fill picture (water-fill.png), whose pixels are about 100 m across:
// close in, its edge is a soft blur that runs onto the land in steps. Here,
// for each group with a fill on the map, the coarse chart's water outside the
// fine chart (shore.pmtiles, shore-<group>.pmtiles) is drawn as vector water,
// sharp at every zoom, in the chart's own depth blues (map.js deep4), and the
// fill is swapped for its copy taken back from the land (water-fill-hd.png),
// so no blur reaches the shore. Under the fine chart's water, the depth, the
// forecast colour and everything else. Only on Satellite: on Dark the
// chart's own land already draws the edge, and Map has no fill.
//
// The order never leaves a gap: the vector water goes on first, and the fill
// is swapped once its tiles for the view are in; going back, the full fill
// returns before the vector water is taken away. A group whose file fails
// (the whole file, or one of its tiles) goes back to its full fill and is
// not tried again on this visit. The standard tier never loads any of it and
// keeps the map as it was.
export const SHORE_LAYER = 'shorewater';
export const SHORE_SOURCE = 'shorewater';
// The chart's depth blues, as map.js draws deep4 and deep5.
export const SHORE_COLOR = Object.freeze(['step', ['to-number', ['get', 'DRVAL1'], 0], '#1f4a6e', 1.8, '#173a59', 5, '#0e2740']);
export const SHORE_FADE_MS = 400;
// A group's files: its chart tiles' name with "shore" for "bay", and its fill
// picture's name with "-hd" (tools/depth/build-shore.py).
export const shoreUrl = tiles => tiles.replace(/bay(-[a-z0-9]+)?\.pmtiles$/, 'shore$1.pmtiles');
export const hdUrl = u => (/-hd\.png(?=$|[?#])/.test(u) ? u : u.replace(/\.png(?=$|[?#])/, '-hd.png'));
export const stdUrl = u => u.replace(/-hd\.png(?=$|[?#])/, '.png');

// groups(): each group with its fill and its charts on the map, as
// { suf, tiles } (its id suffix as map.js names its layers, and its chart
// tiles' address). The charts are needed: the fill taken back leaves the
// fine chart's water near the shore to the chart's own layer (deep5).
export function createShore({ getMap, quality, groups, reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches, wait = 8000 }) {
  let base = 'sat', started = false;
  const st = new Map(); // suffix -> adding | shown | shown-full | dropping
  const failed = new Set(); // suffixes whose file failed: not tried again
  const map = () => getMap();
  const want = () => quality.on('shore');
  const id = suf => ({ src: `${SHORE_SOURCE}${suf}`, layer: `${SHORE_LAYER}${suf}`, fill: `waterfill${suf}` });
  const vis = () => (base === 'sat' ? 'visible' : 'none');
  // Over every group's fill, under all the chart's water.
  const before = m => m.getLayersOrder().find(x => /^deep4(-|$)/.test(x));

  // The fill picture for this group: its full copy or the one taken back.
  // Resolves true once the picture asked for is the one drawn; false if it
  // could not be loaded (the one before stays: MapLibre keeps it until a
  // new picture arrives).
  function fillTo(m, suf, hd) {
    const s = m.getSource(id(suf).fill);
    if (!s?.url) return Promise.resolve(false);
    const url = hd ? hdUrl(stdUrl(s.url)) : stdUrl(s.url);
    if (s.url === url && s.loaded()) return Promise.resolve(true);
    return new Promise(ok => {
      let t = null;
      const done = v => { m.off('data', check); m.off('error', fail); clearTimeout(t); ok(v); };
      const check = () => { if (m.getSource(id(suf).fill) !== s) return done(false); if (s.url === url && s.loaded() && s.image) done(true); };
      const fail = e => { if (e.sourceId === id(suf).fill) done(false); };
      m.on('data', check); m.on('error', fail);
      t = setTimeout(() => done(false), wait);
      if (s.url !== url) s.updateImage({ url, coordinates: s.coordinates });
      check();
    });
  }

  function add(g) {
    const m = map(); const k = id(g.suf);
    if (!m || st.has(g.suf) || failed.has(g.suf) || !m.getSource(k.fill)) return;
    st.set(g.suf, 'adding');
    if (!m.getSource(k.src)) m.addSource(k.src, { type: 'vector', url: `pmtiles://${shoreUrl(g.tiles)}`, attribution: 'Charts: NOAA ENC · Not for navigation' });
    m.addLayer({ id: k.layer, type: 'fill', source: k.src, 'source-layer': 'water4', layout: { visibility: vis() },
      paint: { 'fill-antialias': false, 'fill-color': SHORE_COLOR, 'fill-opacity': 0 } }, before(m));
    const stop = () => { m.off('idle', ready); m.off('sourcedata', onData); };
    const ready = () => {
      if (st.get(g.suf) !== 'adding' || failed.has(g.suf) || !m.getLayer(k.layer)) return stop();
      if (base === 'sat' && !m.isSourceLoaded(k.src)) return;
      stop();
      const ms = reduced() ? 0 : SHORE_FADE_MS;
      m.setPaintProperty(k.layer, 'fill-opacity-transition', { duration: ms, delay: 0 });
      m.setPaintProperty(k.layer, 'fill-opacity', 1);
      // The fill is taken back only once the vector water is fully in.
      setTimeout(() => {
        if (st.get(g.suf) !== 'adding') return;
        fillTo(m, g.suf, true).then(ok => { if (st.get(g.suf) === 'adding') st.set(g.suf, ok ? 'shown' : 'shown-full'); });
      }, ms + 50);
    };
    const onData = e => { if (e.sourceId === k.src && e.isSourceLoaded) ready(); };
    m.on('sourcedata', onData); m.on('idle', ready);
    m.triggerRepaint();
  }

  // A shore file or tile that fails: that group's full fill comes back.
  // MapLibre counts a source whose file failed as loaded, so without this the
  // fill would be taken back with no vector water to take its place.
  function onError(e) {
    const suf = [...st.keys()].find(x => e?.sourceId === id(x).src);
    if (suf === undefined) return;
    failed.add(suf); drop(suf);
  }

  // Back to the map as it was: the full fill first, then the vector water goes.
  function drop(suf) {
    const m = map(); const k = id(suf);
    if (!m || !st.has(suf) || st.get(suf) === 'dropping') return;
    st.set(suf, 'dropping');
    fillTo(m, suf, false).then(() => {
      if (m.getLayer(k.layer)) m.removeLayer(k.layer);
      if (m.getSource(k.src)) m.removeSource(k.src);
      st.delete(suf);
    });
  }

  function sync() {
    const m = map(); if (!m || !started) return;
    if (!want()) { for (const suf of [...st.keys()]) drop(suf); return; }
    for (const g of groups()) add(g);
  }

  quality.onChange(() => { if (!want()) for (const suf of [...st.keys()]) drop(suf); });

  return {
    applyBase(b) {
      base = b; const m = map();
      for (const suf of st.keys()) if (m?.getLayer(id(suf).layer)) m.setLayoutProperty(id(suf).layer, 'visibility', vis());
      sync();
    },
    // After the first view has loaded, once the tier is settled.
    start() { const m = map(); m.on('error', onError); m.once('idle', () => quality.settled().then(() => { started = true; sync(); })); },
    // For tests: each group's state and the fill picture it draws.
    state: () => {
      const m = map(); const fills = {};
      for (const suf of [...st.keys(), ...groups().map(g => g.suf)]) { const s = m?.getSource(id(suf).fill); if (s?.url) fills[suf] = s.url.split('/').pop(); }
      return { want: want(), base, groups: Object.fromEntries(st), failed: [...failed], fills };
    },
  };
}

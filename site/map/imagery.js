// The satellite picture. On the standard tier it is drawn exactly as before
// the upgrade: one USGS layer (base-img, 256 px tiles, slightly dulled). On
// the high tier (quality.js), once the first view has loaded:
//   - the picture is graded (contrast, saturation, brightness) instead of dulled;
//   - from map zoom 8 in it is drawn again at the screen's own density
//     (base-img-hd: the same USGS tiles, asked for one level deeper), faded in
//     over base-img, after which base-img is drawn only below zoom 8, so its
//     tiles are not loaded twice. Below zoom 8 the sharp tiles would be USGS's
//     patchwork of county photos (NAIP, from its level 9), where base-img
//     shows its smooth low-level picture, and would cost about ten times the
//     bytes, so base-img stays there;
//   - a coarse copy (base-img-lo, three levels shallower than base-img) lies
//     under both, so panning and zooming show a soft picture, not bare
//     ground, while the sharp tiles or base-img's arrive; it shows only where
//     neither has its tile yet;
//   - the ground under everything is the picture's own average colour.
// Same source, same licence (USGS The National Map, U.S. Government work):
// USDA NAIP from USGS's level 9 in, NASA Blue Marble and Landsat below it
// (the service's own description), all credited on the About page.
export const IMG_TILES = ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'];
export const IMG_ATTRIBUTION = 'Imagery: USGS The National Map (USDA NAIP)';
export const IMG_SOURCES = ['usgsImg', 'usgsImgHD', 'usgsImgLo'];

// The standard tier's paint, unchanged from before the upgrade.
export const STANDARD_PAINT = Object.freeze({ 'raster-saturation': -0.15, 'raster-brightness-max': 0.92, 'raster-fade-duration': 150 });
export const STANDARD_GROUND = '#2b2e31';
// The high tier's grade, chosen by tools/visual/grade.py over the five test
// views (19 Dec 2026): saturation up about 40% and contrast about 13% over the
// standard paint, brightness within 10%; white labels keep at least 1.6:1
// against the brightest 5% of the picture (before their dark halo), and the
// top grade's gold stays well ahead of the most saturated warm pixels.
export const GRADE = Object.freeze({ 'raster-contrast': 0.1, 'raster-saturation': 0.15, 'raster-brightness-min': 0.02, 'raster-brightness-max': 0.92 });
// The graded picture's typical colour over land at the five views (median),
// for the ground the picture is drawn on while its tiles arrive.
export const GROUND = '#6a715c';
// The sharp copy from this map zoom in (see above).
export const HD_MINZOOM = 8;
const GRADE_KEYS = ['raster-contrast', 'raster-saturation', 'raster-brightness-min', 'raster-brightness-max'];

export function createImagery({ getMap, quality, reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches, dpr = () => globalThis.devicePixelRatio || 1 }) {
  let base = 'sat', hd = 'off', ranged = false; // hd: off | adding | shown
  const map = () => getMap();
  const graded = () => quality.on('grade');
  // The paint for any copy of the picture.
  // The grade and the fade are separate flags: either can be off alone.
  const paint = (fade) => {
    const look = graded() ? { ...GRADE } : { 'raster-saturation': STANDARD_PAINT['raster-saturation'], 'raster-brightness-max': STANDARD_PAINT['raster-brightness-max'] };
    return { ...look, 'raster-fade-duration': quality.on('fade') ? (reduced() ? 0 : fade) : STANDARD_PAINT['raster-fade-duration'] };
  };
  const wantHd = () => quality.on('hd') && dpr() >= 1.5;
  const wantLo = () => wantHd() && quality.on('underlay');
  const ground = (b = base) => (quality.on('fade') && b === 'sat' ? GROUND : STANDARD_GROUND);
  const setVis = (id, on) => { const m = map(); if (m?.getLayer(id)) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  const afterBaseImg = () => { const ids = map().getStyle().layers.map(l => l.id); return ids[ids.indexOf('base-img') + 1]; };

  function applyBase(b) {
    base = b; const m = map(); if (!m?.getLayer) return;
    const sat = b === 'sat';
    setVis('base-img', sat); setVis('base-img-lo', sat); setVis('base-img-hd', sat);
    // Only once the sharp copy has been shown, so the standard tier's style stays as it was.
    if (hd === 'shown' || ranged) { ranged = true; m.setLayerZoomRange('base-img', 0, hd === 'shown' ? HD_MINZOOM : 24); }
    if (m.getLayer('land')) m.setPaintProperty('land', 'background-color', ground());
  }
  // The grade on base-img follows the tier (a step down fades back to the old look).
  function applyGrade() {
    const m = map(); if (!m?.getLayer('base-img')) return;
    const p = paint(150);
    for (const k of GRADE_KEYS) m.setPaintProperty('base-img', k, p[k]);
    m.setPaintProperty('base-img', 'raster-fade-duration', p['raster-fade-duration']);
    if (m.getLayer('land')) m.setPaintProperty('land', 'background-color', ground());
  }

  function addHd() {
    const m = map(); if (hd !== 'off' || !wantHd() || !m) return;
    hd = 'adding';
    const before = afterBaseImg();
    if (wantLo() && !m.getSource('usgsImgLo')) {
      // 2048 px a tile: three levels shallower than base-img, one to four tiles
      // a screen, each reaching well past the screen's edges.
      // Under base-img, so it never covers base-img's sharper picture.
      m.addSource('usgsImgLo', { type: 'raster', tileSize: 2048, maxzoom: 16, tiles: IMG_TILES, attribution: IMG_ATTRIBUTION });
      m.addLayer({ id: 'base-img-lo', type: 'raster', source: 'usgsImgLo', layout: { visibility: base === 'sat' ? 'visible' : 'none' }, paint: { ...paint(0), 'raster-fade-duration': 0 } }, 'base-img');
    }
    // 128 px a tile: about two picture pixels to each screen point, as on a 2x phone.
    m.addSource('usgsImgHD', { type: 'raster', tileSize: 128, maxzoom: 16, tiles: IMG_TILES, attribution: IMG_ATTRIBUTION });
    m.addLayer({ id: 'base-img-hd', type: 'raster', source: 'usgsImgHD', minzoom: HD_MINZOOM, layout: { visibility: base === 'sat' ? 'visible' : 'none' }, paint: { ...paint(250), 'raster-opacity': 0 } }, before);
    // Once the sharp tiles for this view are in, fade them in, then base-img only below HD_MINZOOM.
    const stop = () => { m.off('idle', ready); m.off('sourcedata', onData); };
    const ready = () => {
      if (hd !== 'adding' || !m.getSource('usgsImgHD')) return stop();
      if (base === 'sat' && !m.isSourceLoaded('usgsImgHD')) return;
      stop();
      const ms = reduced() ? 0 : 400;
      m.setPaintProperty('base-img-hd', 'raster-opacity-transition', { duration: ms, delay: 0 });
      m.setPaintProperty('base-img-hd', 'raster-opacity', 1);
      setTimeout(() => { if (hd === 'adding') { hd = 'shown'; applyBase(base); } }, ms + 50);
    };
    const onData = e => { if (e.sourceId === 'usgsImgHD' && e.isSourceLoaded) ready(); };
    m.on('sourcedata', onData); m.on('idle', ready);
  }

  // Back to the standard picture without a gap: base-img first, then the
  // copies go once base-img's tiles for the view are in and have faded in.
  // base-img was out of its zoom range, and MapLibre counts an unused source
  // as loaded until the next frame marks it used and asks for its tiles, so
  // the check waits for that frame. The step down can come from inside a
  // 'render' event (the moving watch), and a once('render') added there runs
  // in the same event, so the wait starts after the current task.
  function dropHd() {
    const m = map(); if (hd === 'off' || !m) return;
    hd = 'off'; applyBase(base);
    const gone = () => {
      for (const id of ['base-img-hd', 'base-img-lo']) if (m.getLayer(id)) m.removeLayer(id);
      for (const id of ['usgsImgHD', 'usgsImgLo']) if (m.getSource(id)) m.removeSource(id);
    };
    if (base !== 'sat') return gone();
    const fade = () => m.getPaintProperty('base-img', 'raster-fade-duration') ?? STANDARD_PAINT['raster-fade-duration'];
    const stop = () => { m.off('idle', check); m.off('sourcedata', onData); };
    const check = () => {
      if (base !== 'sat') { stop(); gone(); }
      else if (m.isSourceLoaded('usgsImg')) { stop(); setTimeout(gone, fade() + 50); }
    };
    const onData = e => { if (e.sourceId === 'usgsImg') check(); };
    setTimeout(() => { m.once('render', () => { m.on('idle', check); m.on('sourcedata', onData); check(); }); m.triggerRepaint(); }, 0);
  }

  quality.onChange(() => { applyGrade(); if (!wantHd()) dropHd(); });

  return {
    // The style's base-img layer, as the tier calls for at the start.
    layer: vis => ({ id: 'base-img', type: 'raster', source: 'usgsImg', layout: { visibility: vis ? 'visible' : 'none' }, paint: paint(150) }),
    source: () => ({ type: 'raster', tileSize: 256, maxzoom: 16, tiles: IMG_TILES, attribution: IMG_ATTRIBUTION }),
    ground,
    applyBase,
    // After the first view has loaded: the sharp picture, if the tier allows.
    start() { const m = map(); m.once('idle', () => quality.settled().then(() => { if (wantHd()) addHd(); })); },
    // For tests.
    state: () => ({ hd, base, graded: graded(), wantHd: wantHd(), ground: ground() }),
  };
}

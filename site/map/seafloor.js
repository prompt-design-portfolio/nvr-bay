// The sculpted seafloor on the high tier (quality.js flag 'seafloor'): NOAA
// Office of Coast Survey BlueTopo depths, filled, smoothed, exaggerated, lit
// by one sun in Blender, coloured and cut into map tiles by
// tools/relief/build-relief.py (site/map/seafloor/, hosted with the site).
// Loaded only by dynamic import from map.js, after the first view and once the
// tier is settled: the standard tier and the first load download none of it.
//
// The tiles are in several files, each under the size GitHub allows: a small
// top file for zooms 7 to 11 and bands of whole z10 tile rows, north to
// south, for zooms 12 to 14. seafloor/seafloor.json lists them. The map sees
// one raster source, so a zoom change falls back on the tiles it already has
// and where two files meet nothing is drawn twice. Its own protocol, nvrsea,
// sends each tile to the one file that holds it (route below) and always
// answers with a picture: a raster tile answered with no data never finishes
// loading, and the map would never be idle. A tile no file holds, over land
// or outside the box, is a 1 x 1 see-through picture.
//
// It is drawn just over the depth colours (depth.js), which stay underneath
// while the tiles load and if a file fails, and under the chart's depth
// contour lines, the forecast colour, the land, the shore lines, the names,
// the heat and the spots, so gold stays the heat's alone. A group whose charts
// come onto the map later puts its water and contours among the others', so
// the order is kept each time the style changes. Under a forecast colour it
// fades to the share the build set (under_forecast in the manifest), so the
// forecast's colours still read. On the Map background it is hidden; on
// Satellite and Dark it shows. Relative depth only, with no numbers: BlueTopo
// is on NAVD88, not chart datum, and is not for navigation.
//
// If the list or a file's header fails to load, the seafloor fades out, is
// taken away and is not tried again on this visit: the depth colours under it
// are the map. A single tile that fails leaves that square to the depth.
//
// The contract this keeps is in tools/relief/README.md (Contracts, C8).
export const SEAFLOOR_SOURCE = 'seafloor';
export const SEAFLOOR_LAYER = 'seafloor';
export const SEAFLOOR_FADE_MS = 400;
export const SEAFLOOR_PROTOCOL = 'nvrsea';
// The credit is on the About page; the map shows none (no attribution control).
export const SEAFLOOR_ATTRIBUTION = 'Seafloor: NOAA Office of Coast Survey BlueTopo, rendered by NVR · Not for navigation';
// A 1 x 1 picture with alpha 0 (tools/relief/contract.py EMPTY_PNG).
export const SEAFLOOR_EMPTY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
// The bands hold whole tile rows at this zoom.
const BAND_ZOOM = 10;
const FILE_NAME = /^(top|b[1-9][0-9]*)-[0-9a-f]{8}\.pmtiles$/;
const TILE_URL = new RegExp(`^${SEAFLOOR_PROTOCOL}://([0-9a-f]{16})/(\\d+)/(\\d+)/(\\d+)$`);
const EMPTY = Uint8Array.from(atob(SEAFLOOR_EMPTY_PNG), c => c.charCodeAt(0));
// A fresh copy each time: the map may hand the bytes on and detach them.
const emptyTile = () => EMPTY.slice().buffer;

// The one file that holds tile z/x/y, or null (the map then answers the empty
// tile): the first file whose zooms hold z and whose rows are null (the top
// file) or hold the tile's z10 row. Bounds are not consulted. The same answers
// as route() in tools/relief/contract.py.
export function route(manifest, z, x, y) {
  if (![z, x, y].every(Number.isInteger)) return null;
  if (z < manifest.minzoom || z > manifest.maxzoom) return null;
  const n = 2 ** z;
  if (x < 0 || x >= n || y < 0 || y >= n) return null;
  for (const f of manifest.files) {
    if (z < f.zooms[0] || z > f.zooms[1]) continue;
    if (f.rows === null) return f.name;
    if (z < BAND_ZOOM || !Array.isArray(f.rows)) continue;
    const r = Math.floor(y / 2 ** (z - BAND_ZOOM));
    if (f.rows[0] <= r && r <= f.rows[1]) return f.name;
  }
  return null;
}

// A list this map can use: the full check is the build's (contract.py
// validate_manifest) and the tests'. File names stay plain names in the list's
// own folder.
const usable = m => !!m && typeof m === 'object' && m.format === 1
  && typeof m.build === 'string' && /^[0-9a-f]{16}$/.test(m.build)
  && Number.isInteger(m.minzoom) && Number.isInteger(m.maxzoom) && m.minzoom <= m.maxzoom && m.tileSize > 0
  && Array.isArray(m.bounds) && m.bounds.length === 4 && m.bounds.every(Number.isFinite)
  && typeof m.under_forecast === 'number' && m.under_forecast >= 0 && m.under_forecast <= 1
  && Array.isArray(m.files) && m.files.length > 0 && m.files[0]?.kind === 'top'
  && m.files.every(f => f && typeof f.name === 'string' && FILE_NAME.test(f.name) && Array.isArray(f.zooms) && f.zooms.length === 2);

export function createSeafloor({
  getMap, quality, manifestUrl, forecastOn = () => false,
  reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  fetchJson = (url, init) => fetch(url, init).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); }),
  PMTiles = null, // the vendored pmtiles.js, looked up when first used
  addProtocol = (name, fn) => maplibregl.addProtocol(name, fn),
}) {
  let state = 'off', base = 'sat'; // off | adding | shown | dropping | failed
  let manifest = null, opacity = 0, faded = false, registered = false;
  // Bumped whenever the seafloor is dropped or fails, so a load, a fade or a
  // drop that was on its way and no longer applies does nothing.
  let run = 0;
  let unwait = () => {};
  const files = [], opened = new Map();
  const map = () => getMap();
  const want = () => quality.on('seafloor');
  // Under a forecast colour, the share the build set; else full.
  const level = () => (manifest && forecastOn() ? manifest.under_forecast : 1);
  const fadeMs = () => (reduced() ? 0 : SEAFLOOR_FADE_MS);
  const vis = () => (base === 'topo' ? 'none' : 'visible');
  // Under the forecast colour and the land. getLayersOrder, not getStyle: the
  // style MapLibre gives back leaves out custom layers, and the forecast
  // colour (fc-gl) is one.
  const before = () => map().getLayersOrder().find(id => id === 'fc-gl' || /^land4(-|$)/.test(id));
  // Then just over the depth and every group's chart water, with every group's
  // contour lines straight after it. Moves only what is out of place, so it
  // settles.
  function place() {
    const m = map(); if (!m?.getLayer(SEAFLOOR_LAYER)) return;
    let ids = m.getLayersOrder();
    const anchor = Math.max(ids.indexOf('depth'), ...ids.map((x, i) => (/^deep[45](-|$)/.test(x) ? i : -1)));
    if (anchor > ids.indexOf(SEAFLOOR_LAYER)) { m.moveLayer(SEAFLOOR_LAYER, ids[anchor + 1]); ids = m.getLayersOrder(); }
    const at = ids.indexOf(SEAFLOOR_LAYER), after = ids[at + 1];
    for (const c of ids.filter((x, i) => /^contour(-|$)/.test(x) && i < at)) m.moveLayer(c, after);
  }
  function setOpacity(m, v, ms) {
    m.setPaintProperty(SEAFLOOR_LAYER, 'raster-opacity-transition', { duration: ms, delay: 0 });
    m.setPaintProperty(SEAFLOOR_LAYER, 'raster-opacity', v);
    opacity = v;
  }
  // Taken away, it is not added again on this visit, but the protocol stays
  // registered for the page's life: let go of the opened files, their headers
  // and their directories, so a step-down really lightens the phone. A tile
  // read still on its way keeps its own file; with the source gone the map
  // asks for no more.
  function remove(m) {
    if (m?.getLayer(SEAFLOOR_LAYER)) m.removeLayer(SEAFLOOR_LAYER);
    if (m?.getSource(SEAFLOOR_SOURCE)) m.removeSource(SEAFLOOR_SOURCE);
    opacity = 0; faded = false;
    opened.clear();
  }

  // A file of the list, opened once: its header read, then its tiles.
  function open(name) {
    let a = opened.get(name);
    if (!a) {
      const Pm = PMTiles || globalThis.pmtiles.PMTiles;
      const pm = new Pm(new URL(name, manifestUrl).href);
      a = { pm, header: Promise.resolve().then(() => pm.getHeader()).then(h => { if (!files.includes(name)) files.push(name); return h; }) };
      opened.set(name, a);
    }
    return a;
  }

  // The protocol: nvrsea://<build>/{z}/{x}/{y}. Never answers no data.
  async function tile(params, abort) {
    const signal = abort?.signal;
    const t = TILE_URL.exec(params?.url ?? '');
    if (!t || !manifest || t[1] !== manifest.build) throw new Error(`seafloor: no such tile ${params?.url}`);
    const [z, x, y] = [+t[2], +t[3], +t[4]];
    const name = route(manifest, z, x, y);
    // No file holds it, or the seafloor failed and is fading out: nothing new is opened.
    if (!name || state === 'failed') return { data: emptyTile() };
    const a = open(name);
    // A file whose header fails: the seafloor is taken away (the depth shows).
    try { await a.header; } catch (err) { lost(); throw err; }
    signal?.throwIfAborted?.();
    // A read that fails is that tile's error: its square shows the depth.
    const r = await a.pm.getZxy(z, x, y, signal);
    signal?.throwIfAborted?.();
    return { data: r?.data?.byteLength ? r.data : emptyTile() };
  }

  async function add() {
    const m = map(); if (state !== 'off' || !want() || !m) return;
    state = 'adding';
    const my = ++run;
    const still = () => my === run && state === 'adding' && want();
    // Stepped down on the way: nothing was added, and nothing is.
    const quiet = () => { if (my === run && state === 'adding') state = 'off'; };
    try {
      const got = await fetchJson(manifestUrl, { cache: 'no-cache' });
      if (!still()) return quiet();
      if (!usable(got)) throw new Error('seafloor: the list is not one this map can read');
      manifest = got;
      await open(got.files[0].name).header;
    } catch (err) {
      if (still()) lost(); else quiet();
      return;
    }
    if (!still()) return quiet();
    try {
      if (!registered) { addProtocol(SEAFLOOR_PROTOCOL, tile); registered = true; }
      if (!m.getSource(SEAFLOOR_SOURCE)) {
        m.addSource(SEAFLOOR_SOURCE, { type: 'raster', tiles: [`${SEAFLOOR_PROTOCOL}://${manifest.build}/{z}/{x}/{y}`], tileSize: manifest.tileSize,
          minzoom: manifest.minzoom, maxzoom: manifest.maxzoom, bounds: manifest.bounds, attribution: SEAFLOOR_ATTRIBUTION });
      }
      m.addLayer({ id: SEAFLOOR_LAYER, type: 'raster', source: SEAFLOOR_SOURCE, layout: { visibility: vis() },
        paint: { 'raster-opacity': 0, 'raster-fade-duration': reduced() ? 0 : 300 } }, before());
      opacity = 0;
      place();
      wait(m, my);
    } catch (err) {
      lost();
    }
  }

  // Once its tiles for the view are in (on the Map background, at once: it is
  // hidden there and loads nothing), fade it in to level().
  function wait(m, my) {
    const ready = () => {
      if (my !== run || state !== 'adding' || !m.getLayer(SEAFLOOR_LAYER)) return unwait();
      if (base !== 'topo' && !m.isSourceLoaded(SEAFLOOR_SOURCE)) return;
      unwait();
      const ms = fadeMs();
      faded = true;
      setOpacity(m, level(), ms);
      setTimeout(() => { if (my === run && state === 'adding') state = 'shown'; }, ms + 50);
    };
    const onData = e => { if (e.sourceId === SEAFLOOR_SOURCE && e.isSourceLoaded) ready(); };
    m.on('sourcedata', onData); m.on('idle', ready);
    unwait = () => { m.off('idle', ready); m.off('sourcedata', onData); unwait = () => {}; };
    if (base === 'topo') ready();
  }

  // Back to the depth colours: fade the seafloor out, then take it away.
  function drop() {
    if (state === 'off' || state === 'dropping' || state === 'failed') return;
    const m = map(), my = ++run;
    unwait();
    if (!m?.getLayer(SEAFLOOR_LAYER)) { remove(m); state = 'off'; return; }
    state = 'dropping';
    const ms = reduced() || base === 'topo' ? 0 : SEAFLOOR_FADE_MS;
    setOpacity(m, 0, ms);
    setTimeout(() => { if (my === run && state === 'dropping') { remove(m); state = 'off'; } }, ms + 50);
  }

  // The list or a file failed: faded out as on a step-down, not cut in one
  // frame, then taken away, and not tried again on this visit. The state is
  // failed at once and the opened files are let go at once: nothing waits on
  // the fade, and a square asked for meanwhile gets the empty tile.
  function lost() {
    if (state === 'off' || state === 'failed') return;
    const m = map();
    run++; unwait();
    state = 'failed';
    opened.clear();
    if (!m?.getLayer(SEAFLOOR_LAYER) || opacity === 0) { remove(m); return; }
    const ms = reduced() || base === 'topo' ? 0 : SEAFLOOR_FADE_MS;
    setOpacity(m, 0, ms);
    setTimeout(() => remove(m), ms + 50);
  }

  // MapLibre counts a source whose file failed as loaded: without this the
  // seafloor would read as shown with nothing drawn. A tile's error (e.tile)
  // leaves that square to the depth.
  function onError(e) {
    if (e?.sourceId !== SEAFLOOR_SOURCE || e.tile) return;
    lost();
  }

  quality.onChange(() => { if (!want()) drop(); });

  return {
    applyBase(b) { base = b; const m = map(); if (m?.getLayer(SEAFLOOR_LAYER)) m.setLayoutProperty(SEAFLOOR_LAYER, 'visibility', vis()); },
    // After the first view has loaded, once the tier is settled.
    start() {
      const m = map(); if (!m) return;
      m.on('error', onError); m.on('styledata', place);
      m.once('idle', () => quality.settled().then(() => { if (want()) add(); }));
    },
    // A forecast colour came on or went off: fade to the new level.
    forecast() {
      const m = map();
      if (!faded || (state !== 'adding' && state !== 'shown') || !m?.getLayer(SEAFLOOR_LAYER)) return;
      setOpacity(m, level(), fadeMs());
    },
    // For tests.
    state: () => ({ state, want: want(), base, opacity, level: level(), build: manifest?.build ?? null, files: [...files] }),
  };
}

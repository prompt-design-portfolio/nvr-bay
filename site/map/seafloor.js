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
// forecast's colours still read. Under the gold heat, which is drawn only when
// zoomed out, it is at that same share where the heat is full (zoom
// heatZooms[0] and out) and comes back to full as the heat fades out (by
// heatZooms[1]), a ramp on the zoom in MapLibre itself: lit relief under the
// gold made it read khaki and green (25 Dec 2026), and the relief's detail
// shows from zoom 11, where the heat's wide glow is gone. The small glow round
// each Very good and Prime spot goes on past zoom 11, over the seafloor at
// full, and keeps its gold (measured 26 Dec 2026; tests/seafloor.browser.mjs,
// the spots' glow). On the Map background it is hidden; on
// Satellite and Dark it shows. Relative depth only, with no numbers: BlueTopo
// is on NAVD88, not chart datum, and is not for navigation.
//
// Under a forecast colour means from the first forecast colour drawn until
// the forecast goes off (forecast.js drawn()), not frame by frame: playing the
// hours through, an hour with no frame would otherwise make the relief flash
// bright and dim. A forecast that cannot be drawn at all leaves the seafloor
// at the level it has without a forecast: full, or the heat's ramp on the
// zoom while the heat is drawn.
//
// If the list or the top file fails to load at the start, or a file answers
// that it is gone (a newer seafloor was published while the page was open),
// the seafloor fades out, is taken away and is not tried again on this visit:
// the depth colours under it are the map. A file whose header fails any other
// way (a dropped request, also pmtiles.js's own re-read after a publish)
// leaves its squares to the depth and is opened afresh when the map next asks
// for one of them; one whose header is slow keeps it coming for the tiles
// after. A tile the map no longer wants lets go at once, and one whose file or
// read is slow fails after a time limit, so the seafloor holds the map's other
// pictures up no longer than that.
//
// Its files are read past the browser's HTTP cache. Pages gives every file a
// new ETag at each publish, and a browser that has part of a file kept asks
// for more of it "if it is still the same" (If-Range): after a publish the
// answer is then the whole file, up to 45 MB for a band. The map keeps the
// tiles it has drawn, so little is lost.
//
// The contract this keeps is in tools/relief/README.md (Contracts, C8).
export const SEAFLOOR_SOURCE = 'seafloor';
export const SEAFLOOR_LAYER = 'seafloor';
export const SEAFLOOR_FADE_MS = 400;
export const SEAFLOOR_PROTOCOL = 'nvrsea';
// How long a tile may wait for its file's header, and for its own read, before
// it counts as failed (that square shows the depth). The header itself keeps
// coming for the tiles after; one still on its way after SEAFLOOR_STALE_MS is
// given up on and the file opened afresh, though if it then arrives before
// the fresh one it is used. The read limit is long: a read that is slow but
// moving is using its place, not holding one.
export const SEAFLOOR_HEADER_MS = 8000;
export const SEAFLOOR_READ_MS = 45000;
export const SEAFLOOR_STALE_MS = 30000;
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
const isAbort = (err, signal) => !!signal?.aborted || err?.name === 'AbortError';
// pmtiles.js reports a missing file as "Bad response code: 404".
const isGone = err => /\bresponse code: (404|410)\b/i.test(String(err?.message ?? err));
const abortError = signal => signal?.reason ?? new DOMException('The tile is no longer wanted', 'AbortError');

// p, or an AbortError as soon as signal aborts, or an error after ms: whichever
// comes first. MapLibre frees a tile's place in its queue of pictures only when
// the handler settles, so a wait that ignored the signal would hold the
// satellite's tiles back behind seafloor tiles nobody wants.
function within(p, signal, ms, what) {
  if (signal?.aborted) { p?.catch?.(() => {}); return Promise.reject(abortError(signal)); }
  return new Promise((resolve, reject) => {
    const done = (f, v) => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); f(v); };
    const onAbort = () => done(reject, abortError(signal));
    const timer = setTimeout(() => done(reject, new Error(`seafloor: ${what} took over ${ms} ms`)), ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
    p.then(v => done(resolve, v), e => done(reject, e));
  });
}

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
  // Whether the gold heat is drawn (switched on, with spots that give heat),
  // and the zooms over which it fades out (hotgl.js HEAT_FADE_ZOOMS).
  heatOn = () => false, heatZooms = [9, 11],
  reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  fetchJson = (url, init) => fetch(url, init).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); }),
  PMTiles = null, // the vendored pmtiles.js, looked up when first used
  FetchSource = null, // its FetchSource, the same way
  addProtocol = (name, fn) => maplibregl.addProtocol(name, fn),
  dpr = () => globalThis.devicePixelRatio || 1,
  timeouts: limits = {},
}) {
  const timeouts = { header: SEAFLOOR_HEADER_MS, read: SEAFLOOR_READ_MS, stale: SEAFLOOR_STALE_MS, ...limits };
  let state = 'off', base = 'sat'; // off | adding | shown | dropping | failed
  let manifest = null, opacity = 0, faded = false, registered = false;
  // Bumped whenever the seafloor is dropped or fails, so a load, a fade or a
  // drop that was on its way and no longer applies does nothing.
  let run = 0;
  // Tiles the protocol is answering now: each holds one of MapLibre's places
  // for pictures until it settles (state().pending, for the tests).
  let pending = 0;
  let unwait = () => {};
  const files = [], opened = new Map();
  const map = () => getMap();
  const want = () => quality.on('seafloor');
  // Under a forecast colour, the share the build set; under the heat, that
  // share while the heat is full, back to full as it fades out by zoom; else
  // full. A number, or MapLibre's ramp on the zoom.
  const level = () => {
    if (!manifest) return 1;
    const u = manifest.under_forecast;
    if (forecastOn()) return u;
    if (heatOn() && u < 1) return ['interpolate', ['linear'], ['zoom'], heatZooms[0], u, heatZooms[1], 1];
    return 1;
  };
  // A level's value at the zoom shown (for the tests' state).
  const at = v => {
    if (typeof v === 'number') return v;
    const z = map()?.getZoom?.() ?? 0, [, , , z0, a, z1, b] = v;
    return z <= z0 ? a : z >= z1 ? b : a + (b - a) * (z - z0) / (z1 - z0);
  };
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

  // A file of the list, opened once: its header read, then its tiles. Read
  // with cache 'no-store' (pmtiles.js's own switch for it), so the browser
  // never asks "if it is still the same" (see the top of this file). A header
  // that fails lets the file go, whoever was waiting, so the next tile opens
  // it afresh; one still on its way after timeouts.stale is given up on, and
  // used after all if it arrives while the fresh one is still on its way.
  function open(name) {
    let a = opened.get(name);
    if (a?.waiting && Date.now() - a.at > timeouts.stale) { opened.delete(name); a = null; }
    if (!a) {
      const Pm = PMTiles || globalThis.pmtiles.PMTiles, Src = FetchSource || globalThis.pmtiles?.FetchSource;
      const url = new URL(name, manifestUrl).href;
      // With no FetchSource (a stand-in PMTiles in a test), the address alone.
      let src = url;
      if (Src) { src = new Src(url); src.chromeWindowsNoCache = true; }
      const pm = new Pm(src);
      const e = { pm, at: Date.now(), waiting: true };
      const letGo = () => { if (opened.get(name) === e) opened.delete(name); };
      quiet(pm, letGo);
      e.header = Promise.resolve().then(() => pm.getHeader()).then(
        h => {
          e.waiting = false;
          const now = opened.get(name);
          if (now === e || now?.waiting) { opened.set(name, e); if (!files.includes(name)) files.push(name); }
          return h;
        },
        err => { e.waiting = false; letGo(); throw err; });
      // Never an unhandled rejection: each tile that waits on it handles its own.
      e.header.catch(() => {});
      opened.set(name, e);
      a = e;
    }
    return a;
  }
  // pmtiles.js, on a file whose ETag changed (each publish), reads its header
  // again in the background and leaves the promises of that re-read unwatched:
  // when it fails, the file gone or the request dropped, each would be an
  // uncaught error, and pmtiles.js keeps the failure for good, so every later
  // read of the file would fail at once. Watched here, and a failed re-read
  // lets the file go (the next tile opens it afresh); the tile's own read
  // reports the failure.
  function quiet(pm, letGo) {
    const c = pm?.cache;
    if (typeof c?.invalidate !== 'function' || typeof c.invalidations?.get !== 'function') return;
    const inv = c.invalidate.bind(c);
    c.invalidate = s => {
      const p = inv(s);
      p?.catch?.(letGo);
      c.invalidations.get(s?.getKey?.())?.catch?.(letGo);
      return p;
    };
  }

  // The protocol: nvrsea://<build>/{z}/{x}/{y}. Never answers no data.
  async function tile(params, abort) {
    pending++;
    try { return await answer(params, abort); } finally { pending--; }
  }
  async function answer(params, abort) {
    const signal = abort?.signal;
    const t = TILE_URL.exec(params?.url ?? '');
    if (!t || !manifest || t[1] !== manifest.build) throw new Error(`seafloor: no such tile ${params?.url}`);
    const [z, x, y] = [+t[2], +t[3], +t[4]];
    const name = route(manifest, z, x, y);
    // No file holds it, or the seafloor failed and is fading out: nothing new is opened.
    if (!name || state === 'failed') return { data: emptyTile() };
    const a = open(name);
    try {
      await within(a.header, signal, timeouts.header, `the header of ${name}`);
    } catch (err) {
      if (isAbort(err, signal)) throw err;
      // A file that is gone: the seafloor is taken away (the depth shows). Any
      // other failure is this square's error: a file whose header failed was
      // let go (open()) and is opened afresh at its next tile; one that is
      // only slow keeps its header coming. (The top file's first header was
      // read before the source was added: a failure there is add()'s.)
      if (isGone(err)) lost();
      throw err;
    }
    if (signal?.aborted) throw abortError(signal);
    // The read follows the tile's own signal, and is called off if it is too slow.
    const ac = new AbortController();
    const stop = () => ac.abort(abortError(signal));
    if (signal?.aborted) stop(); else signal?.addEventListener?.('abort', stop, { once: true });
    try {
      // A read that fails is that tile's error: its square shows the depth.
      const r = await within(a.pm.getZxy(z, x, y, ac.signal), signal, timeouts.read, `tile ${z}/${x}/${y}`);
      return { data: r?.data?.byteLength ? r.data : emptyTile() };
    } catch (err) {
      // Given up on (too slow): the read itself is called off too.
      if (!ac.signal.aborted) ac.abort(err);
      if (!isAbort(err, signal) && isGone(err)) lost();
      throw err;
    } finally {
      signal?.removeEventListener?.('abort', stop);
    }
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
        // The pictures are twice tileSize across, sharp on 2x and 3x screens.
        // A 1x screen draws them at their own size, and so asks for a quarter
        // as many (the sharper satellite is left off there for the same reason).
        const size = dpr() < 1.5 ? 2 * manifest.tileSize : manifest.tileSize;
        m.addSource(SEAFLOOR_SOURCE, { type: 'raster', tiles: [`${SEAFLOOR_PROTOCOL}://${manifest.build}/{z}/{x}/{y}`], tileSize: size,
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
    // Already fading out after a step-down: let go of the files, and let the
    // fade end as it would (then off, as after any step-down).
    if (state === 'dropping') { opened.clear(); return; }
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
    // A forecast colour, or the heat, came on or went off: fade to the new level.
    forecast() {
      const m = map();
      if (!faded || (state !== 'adding' && state !== 'shown') || !m?.getLayer(SEAFLOOR_LAYER)) return;
      setOpacity(m, level(), fadeMs());
    },
    // For tests.
    // opacity and level: their values at the zoom shown.
    state: () => ({ state, want: want(), base, opacity: at(opacity), level: at(level()), build: manifest?.build ?? null, files: [...files], pending }),
  };
}

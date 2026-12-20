// A crisp shoreline over the satellite picture on the high tier (quality.js
// flag 'shore'), from tools/depth/build-shore.py.
//
// Over the satellite picture, water outside the fine (band 5) charts is the
// navy fill picture (water-fill.png), whose pixels are about 100 m across:
// close in, its edge is a soft blur that runs onto the land in steps. Here,
// for each group with its fill and its charts on the map, the coarse chart's
// water outside the fine chart (shore.pmtiles, shore-<group>.pmtiles) is
// drawn as vector water, sharp at every zoom, in the chart's own depth blues
// (map.js deep4), and the fill is swapped for its copy taken back from the
// land (water-fill-hd.png), so no blur reaches the shore. Under the fine
// chart's water, the depth, the forecast colour and everything else.
//
// Two groups' fills overlap (Maryland's runs south to 37.36, Virginia's
// north to 38.9), and either one's blur over the land would undo the other's
// sharp edge. So where a group is taken back, every other fill leaves out
// the water that group's charts reach (water-fill-va-xmd.png: Virginia's
// fill without Maryland's charted water), and where both are taken back and
// both groups' charts reach, the group whose id comes first draws it
// (water-fill-hd-xva.png, water-fill-va-hd-xmd.png).
//
// The order never leaves water undrawn. A fill is taken back only once its
// group's vector water has loaded and faded in; a fill leaves out another
// group's water only while that group's own fill and charts draw it, and
// never while that group leaves the same water to it; going back, the fills
// are whole again before the vector water is taken away. Each picture is
// changed only once the last change has been drawn, and one that fails to
// load is tried again later (the one before stays drawn). A group whose
// shore file fails (the whole file, or one of its tiles) goes back to its
// full fill and is not tried again on this visit. The vector water loads on
// every background (unseen off the satellite), so it is ready when the
// visitor switches to Satellite. The standard tier never loads any of it
// and keeps the map as it was.
export const SHORE_LAYER = 'shorewater';
export const SHORE_SOURCE = 'shorewater';
// The chart's depth blues, as map.js draws deep4 and deep5.
export const SHORE_COLOR = Object.freeze(['step', ['to-number', ['get', 'DRVAL1'], 0], '#1f4a6e', 1.8, '#173a59', 5, '#0e2740']);
export const SHORE_FADE_MS = 400;
const RETRIES = 3;
// A group's files: its chart tiles' name with "shore" for "bay", and its fill
// picture's copies (tools/depth/build-shore.py): "-hd" taken back from the
// land, "-x<id>" leaving out the water group <id>'s charts reach.
export const shoreUrl = tiles => tiles.replace(/bay(-[a-z0-9]+)?\.pmtiles$/, 'shore$1.pmtiles');
const END = /(-hd)?(?:-x([a-z0-9]+))?\.png(?=$|[?#])/;
export const stdUrl = u => u.replace(END, '.png');
export const fillUrl = (u, { hd = false, x = null } = {}) => stdUrl(u).replace(/\.png(?=$|[?#])/, `${hd ? '-hd' : ''}${x ? `-x${x}` : ''}.png`);
export const hdUrl = u => fillUrl(u, { hd: true });
export const fillKind = u => { const m = END.exec(u); return { hd: !!m?.[1], x: m?.[2] || null }; };
// Whether picture u of group g leaves out the water that both g's charts and
// group o's reach: its -x<o> copy does, unless g is taken back too and comes
// first (then o's copy leaves it).
const leavesShared = (g, u, o) => { const k = fillKind(u); return k.x === o.id && (!k.hd || g.id > o.id); };

// groups(): every group with its fill on the map, as { id, suf, tiles,
// charts }: its id, its id suffix as map.js names its layers, its chart
// tiles' address (null if it has none), and whether its charts are on the
// map. Only a group with its charts gets vector water: the fill taken back
// leaves the fine chart's water near the shore to the chart's own layer
// (deep5).
export function createShore({ getMap, quality, groups, reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches, wait = 8000, retryMs = 2000 }) {
  let base = 'sat', started = false, busy = false, again = false;
  const vec = new Map(); // suffix -> adding | ready | dropping (its vector water)
  const failed = new Set(); // suffixes whose shore file failed: not tried again
  const drawn = new Map(); // suffix -> the fill picture drawn, as far as is known
  const tries = new Map(); // picture address -> failed loads
  const pending = new Map(); // suffix -> [picture before, picture asked]: either may be drawn
  const map = () => getMap();
  const want = () => quality.on('shore');
  const id = suf => ({ src: `${SHORE_SOURCE}${suf}`, layer: `${SHORE_LAYER}${suf}`, fill: `waterfill${suf}` });
  // Over every group's fill, under all the chart's water.
  const before = m => m.getLayersOrder().find(x => /^deep4(-|$)/.test(x));
  const opacity = suf => (base === 'sat' && vec.get(suf) !== 'adding' ? 1 : 0);
  const box = c => [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))];
  const overlap = (m, a, b) => {
    const p = m.getSource(id(a.suf).fill)?.coordinates, q = m.getSource(id(b.suf).fill)?.coordinates;
    if (!p || !q) return false;
    const [x, y] = [box(p), box(q)];
    return x[0] < y[2] && y[0] < x[2] && x[1] < y[3] && y[1] < x[3];
  };

  // The picture each group's fill should draw now.
  function targets(m, gs) {
    const hd = new Set(gs.filter(g => want() && vec.get(g.suf) === 'ready').map(g => g.suf));
    const t = new Map();
    for (const g of gs) {
      const s = m.getSource(id(g.suf).fill);
      if (!s?.url) continue;
      // Another group taken back, over this one. With more than one, none is
      // left out (safe: each fill whole).
      const over = gs.filter(o => o.suf !== g.suf && hd.has(o.suf) && o.charts && overlap(m, g, o));
      t.set(g.suf, fillUrl(s.url, { hd: hd.has(g.suf), x: g.tiles && over.length === 1 ? over[0].id : null }));
    }
    return t;
  }
  // The picture drawn: what was asked once it loaded, or the map's own.
  function seen(m, g) {
    if (pending.has(g.suf)) return null;
    if (drawn.has(g.suf)) return drawn.get(g.suf);
    const s = m.getSource(id(g.suf).fill);
    if (s?.url && s.loaded() && s.image) { drawn.set(g.suf, s.url); return s.url; }
    return null;
  }
  // Whether group g may draw picture u now: if it leaves out water both it
  // and another group chart, that group must not be leaving it out too.
  const drawnOf = (m, o) => pending.get(o.suf) || [seen(m, o) || ''];
  const safe = (m, gs, g, u) => gs.every(o => o.suf === g.suf || !leavesShared(g, u, o) || !drawnOf(m, o).some(p => leavesShared(o, p || '', g)));

  // The fill picture for this group. Resolves true once it is the one drawn,
  // false if it failed (MapLibre keeps the one before) or is slow: then the
  // answer is still awaited, and until it comes either picture may be drawn.
  function fillTo(m, suf, url) {
    const s = m.getSource(id(suf).fill), was = drawn.get(suf) ?? null;
    if (!s?.url) return Promise.resolve(false);
    pending.set(suf, [was, url]);
    return new Promise(ok => {
      let answered = false;
      const answer = v => { if (answered) return reconcile(); answered = true; clearTimeout(t); ok(v); };
      const end = pic => { m.off('data', check); m.off('error', fail); pending.delete(suf); if (pic) drawn.set(suf, pic); else drawn.delete(suf); };
      const check = () => {
        if (m.getSource(id(suf).fill) !== s) { end(null); return answer(false); }
        if (s.url === url && s.loaded() && s.image) { end(url); answer(true); }
      };
      const fail = e => { if (e.sourceId === id(suf).fill) { end(was); answer(false); } };
      const t = setTimeout(() => { answered = true; ok(false); }, wait);
      m.on('data', check); m.on('error', fail);
      s.updateImage({ url, coordinates: s.coordinates });
    });
  }

  // Brings every fill to its picture, one safe step at a time, then takes
  // away the vector water no longer wanted.
  function reconcile() {
    if (!started) return;
    if (busy) { again = true; return; }
    busy = true;
    run().catch(() => {}).finally(() => { busy = false; if (again) { again = false; reconcile(); } });
  }
  async function run() {
    const m = map(); if (!m) return;
    const skip = new Set(); // failed on this pass: the others go on
    for (;;) {
      const gs = groups(), t = targets(m, gs);
      const todo = gs.filter(g => !skip.has(g.suf) && t.has(g.suf) && seen(m, g) !== null && seen(m, g) !== t.get(g.suf) && (tries.get(t.get(g.suf)) || 0) < RETRIES);
      const next = todo.find(g => safe(m, gs, g, t.get(g.suf)));
      if (!next) break;
      const url = t.get(next.suf);
      if (!(await fillTo(m, next.suf, url))) {
        skip.add(next.suf);
        tries.set(url, (tries.get(url) || 0) + 1);
        if (tries.get(url) < RETRIES) setTimeout(reconcile, retryMs * tries.get(url));
      }
    }
    // Vector water no longer wanted goes once its fill is whole again.
    for (const [suf, v] of [...vec]) {
      if (v !== 'dropping' || pending.has(suf) || fillKind(drawn.get(suf) || '').hd) continue;
      const k = id(suf), m2 = map();
      if (m2.getLayer(k.layer)) m2.removeLayer(k.layer);
      if (m2.getSource(k.src)) m2.removeSource(k.src);
      vec.delete(suf);
    }
  }

  function add(g) {
    const m = map(); const k = id(g.suf);
    if (!m || vec.has(g.suf) || failed.has(g.suf) || !g.charts || !g.tiles || !m.getSource(k.fill)) return;
    vec.set(g.suf, 'adding');
    if (!m.getSource(k.src)) m.addSource(k.src, { type: 'vector', url: `pmtiles://${shoreUrl(g.tiles)}`, attribution: 'Charts: NOAA ENC · Not for navigation' });
    // Seen only over the satellite, but on every background, so its tiles
    // load wherever the visitor is.
    m.addLayer({ id: k.layer, type: 'fill', source: k.src, 'source-layer': 'water4',
      paint: { 'fill-antialias': false, 'fill-color': SHORE_COLOR, 'fill-opacity': 0 } }, before(m));
    const stop = () => { m.off('idle', ready); m.off('sourcedata', onData); };
    const ready = () => {
      if (vec.get(g.suf) !== 'adding' || failed.has(g.suf) || !m.getLayer(k.layer)) return stop();
      if (!m.isSourceLoaded(k.src)) return;
      stop();
      const ms = reduced() || base !== 'sat' ? 0 : SHORE_FADE_MS;
      m.setPaintProperty(k.layer, 'fill-opacity-transition', { duration: ms, delay: 0 });
      m.setPaintProperty(k.layer, 'fill-opacity', base === 'sat' ? 1 : 0);
      // The fill is taken back only once the vector water is fully in.
      setTimeout(() => { if (vec.get(g.suf) === 'adding') { vec.set(g.suf, 'ready'); reconcile(); } }, ms + 50);
    };
    const onData = e => { if (e.sourceId === k.src && e.isSourceLoaded) ready(); };
    m.on('sourcedata', onData); m.on('idle', ready);
    m.triggerRepaint();
  }

  // A shore file or tile that fails: that group's full fill comes back.
  // MapLibre counts a source whose file failed as loaded, so without this the
  // fill would be taken back with no vector water to take its place.
  function onError(e) {
    const suf = [...vec.keys()].find(x => e?.sourceId === id(x).src);
    if (suf === undefined) return;
    failed.add(suf); drop(suf);
  }
  // Back to the map as it was: the fills whole first, then the vector water goes.
  function drop(suf) { if (vec.has(suf)) { vec.set(suf, 'dropping'); reconcile(); } }

  function sync() {
    const m = map(); if (!m || !started) return;
    if (!want()) { for (const suf of [...vec.keys()]) drop(suf); return; }
    for (const g of groups()) add(g);
    reconcile();
  }

  quality.onChange(() => { if (!want()) for (const suf of [...vec.keys()]) drop(suf); });

  return {
    applyBase(b) {
      base = b; const m = map();
      for (const suf of vec.keys()) {
        if (!m?.getLayer(id(suf).layer)) continue;
        m.setPaintProperty(id(suf).layer, 'fill-opacity-transition', { duration: 0, delay: 0 });
        m.setPaintProperty(id(suf).layer, 'fill-opacity', opacity(suf));
      }
      sync();
    },
    // After the first view has loaded, once the tier is settled.
    start() {
      const m = map(); m.on('error', onError);
      // On idle only after new tiles, data or a style change: what it decides
      // depends on nothing else, and a forecast layer that animates sends the
      // map idle after about every second frame (Stage 3).
      let dirty = true;
      for (const ev of ['data', 'sourcedata', 'styledata']) m.on(ev, () => { dirty = true; });
      m.once('idle', () => quality.settled().then(() => {
        started = true; sync();
        m.on('idle', () => { if (!dirty) return; dirty = false; reconcile(); });
      }));
    },
    // For tests: each group's state and the fill picture it draws.
    state: () => {
      const m = map(), fills = {}, gs = groups(), t = m ? targets(m, gs) : new Map();
      for (const g of gs) { const u = (m && seen(m, g)) || m?.getSource(id(g.suf).fill)?.url; if (u) fills[g.suf] = u.split('/').pop(); }
      const groupsSt = {};
      for (const [suf, v] of vec) {
        const u = drawn.get(suf) || '', tgt = t.get(suf) || '';
        groupsSt[suf] = v === 'dropping' ? 'dropping' : v === 'adding' ? 'adding'
          : fillKind(u).hd ? 'shown' : (tries.get(tgt) || 0) >= RETRIES ? 'shown-full' : 'adding';
      }
      const settled = !busy && gs.every(g => !t.has(g.suf) || seen(m, g) === t.get(g.suf) || (tries.get(t.get(g.suf)) || 0) >= RETRIES);
      return { want: want(), base, groups: groupsSt, failed: [...failed], fills, settled };
    },
  };
}

// A stand-in for a MapLibre map's style, for the high tier's layer modules
// (site/map/depth.js, shore.js, seafloor.js): layers in order, sources, events. Like
// MapLibre, getStyle() leaves custom layers (the forecast colour, fc-gl) out
// and getLayersOrder() has them.
export function fakeStyle(order, { custom = ['fc-gl'] } = {}) {
  let ids = [...order];
  const layers = new Map(order.map(id => [id, { id, layout: {}, paint: {} }]));
  const sources = new Map(), ev = new Map(), log = [];
  const m = {
    log, sources, loadedSources: new Set(),
    ids: () => [...ids],
    getLayersOrder: () => [...ids],
    getStyle: () => ({ layers: ids.filter(i => !custom.includes(i)).map(id => ({ id })) }),
    addSource(id, s) { if (sources.has(id)) throw new Error(`source ${id} exists`); sources.set(id, s.type === 'image' ? imageSource(m, id, s) : { ...s }); log.push(`+source ${id}`); },
    getSource: id => sources.get(id),
    removeSource(id) { sources.delete(id); log.push(`-source ${id}`); },
    addLayer(l, before) {
      if (layers.has(l.id)) throw new Error(`layer ${l.id} exists`);
      const i = before == null ? -1 : ids.indexOf(before);
      if (before != null && i < 0) throw new Error(`no layer ${before}`);
      ids.splice(i < 0 ? ids.length : i, 0, l.id);
      layers.set(l.id, { ...l, layout: { ...(l.layout || {}) }, paint: { ...(l.paint || {}) } }); log.push(`+layer ${l.id}`);
    },
    getLayer: id => layers.get(id),
    removeLayer(id) { ids = ids.filter(x => x !== id); layers.delete(id); log.push(`-layer ${id}`); },
    moveLayer(id, before) {
      if (!layers.has(id)) throw new Error(`no layer ${id}`);
      if (before != null && !layers.has(before)) throw new Error(`no layer ${before}`);
      ids = ids.filter(x => x !== id);
      const i = before == null ? ids.length : ids.indexOf(before);
      ids.splice(i, 0, id); log.push(`~layer ${id}`);
    },
    setPaintProperty(id, k, v) { layers.get(id).paint[k] = v; },
    setLayoutProperty(id, k, v) { layers.get(id).layout[k] = v; },
    // Tiled sources (vector, raster-dem, raster) are loaded only once a test says so.
    isSourceLoaded: id => m.loadedSources.has(id) || !['vector', 'raster-dem', 'raster'].includes(sources.get(id)?.type),
    on(t, f) { if (!ev.has(t)) ev.set(t, new Set()); ev.get(t).add(f); },
    off(t, f) { ev.get(t)?.delete(f); },
    once(t, f) { const g = e => { m.off(t, g); f(e); }; m.on(t, g); },
    fire(t, e = {}) { for (const f of [...(ev.get(t) || [])]) f(e); },
    listeners: t => ev.get(t)?.size || 0,
    triggerRepaint() {},
  };
  return m;
}

// An image source as MapLibre's: updateImage keeps the picture drawn until
// the new one has loaded (or failed), then fires data (or error).
function imageSource(m, id, s) {
  const src = {
    type: 'image', url: s.url, coordinates: s.coordinates, image: {}, _loaded: true, fail: new Set(), ms: 5,
    loaded() { return this._loaded; },
    updateImage({ url }) {
      this.url = url; this._loaded = false;
      setTimeout(() => {
        if (this.url !== url) return;
        this._loaded = true;
        if (this.fail.has(url)) return m.fire('error', { sourceId: id, error: new Error('404') });
        this.image = { url }; m.log.push(`=image ${id} ${url.split('/').pop()}`); m.fire('data', { sourceId: id, dataType: 'source' });
      }, this.ms);
      return this;
    },
  };
  return src;
}

// A quality tier stand-in: flags on or off, and a change to tell the modules.
export function fakeQuality(flags) {
  const fs = new Set();
  return {
    on: n => !!flags[n], onChange: f => fs.add(f), settled: () => Promise.resolve(),
    set(next) { flags = next; for (const f of fs) f(); },
  };
}

export const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

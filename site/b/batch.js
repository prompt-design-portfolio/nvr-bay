// The page a pack's QR code opens: /b/#NB-L347-5A. It shows a batch only
// once an owner has published it from NVR HQ (data/batches.json holds only
// published batches, and only these fields). Otherwise: NVR Baits and a link.
addEventListener('hashchange', () => location.reload());
(async () => {
  const code = decodeURIComponent(location.hash.slice(1)).toUpperCase();
  if (!/^NB-[A-Z]\d{3}-[57][A-Z]$/.test(code)) return;
  let list = [];
  try { const r = await fetch('../data/batches.json', { cache: 'no-store' }); if (r.ok) list = (await r.json()).batches || []; } catch {}
  const b = list.find(x => x.code === code);
  if (!b) return;
  const el = document.getElementById('batch');
  const row = (k, v) => { if (!v) return; const p = document.createElement('p'); const s = document.createElement('strong'); s.textContent = `${k}: `; p.append(s, v); el.append(p); };
  const h = document.createElement('h2'); h.textContent = `Batch ${b.code}`; el.append(h);
  row('Bait', [b.size, b.colour].filter(Boolean).join(', '));
  row('Made', b.made ? new Date(`${b.made}-15T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : null);
  row('Origin', b.origin);
  row('Material', b.material);
  document.title = `Batch ${b.code} · NVR Baits`;
  el.hidden = false;
})();

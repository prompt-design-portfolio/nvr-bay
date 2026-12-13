// The How it works page: rules versions, today's source health and credits,
// read from the same files the map uses.
const $ = s => document.querySelector(s);
const h = (tag, ...kids) => { const [n, ...c] = tag.split('.'); const e = document.createElement(n); if (c.length) e.className = c.join(' '); e.append(...kids.flat().filter(k => k != null)); return e; };
const a = (href, text) => { const e = h('a', text); e.href = href; e.target = '_blank'; e.rel = 'noopener'; return e; };
const get = u => fetch(u, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(u); return r.json(); });
Promise.all([get('ratings/index.json'), get('../data/latest.json'), get('places.json')]).then(([index, report, places]) => {
  $('#rules').replaceChildren(...index.species.map(s => h('li', a(`https://github.com/prompt-design-portfolio/nvr-bay/blob/main/rules/${s.species}.yaml`, s.name), ` · version ${s.rules_version} (${s.rules_status})`)));
  $('#sources').replaceChildren(
    h('ul', ...report.health.map(x => h('li', `${x.name}: ${x.ok} reporting, ${x.failed} not${x.notes?.length ? ` (${x.notes.join('; ')})` : ''}`))),
    h('p.sub', 'Places: ', ...places.sources.flatMap((s, n) => [n ? ' · ' : '', a(s.link, s.name)])));
  $('#credits').textContent = report.credits;
}).catch(() => { $('#sources').replaceChildren(h('p.sub', 'Could not be loaded. Try again with a signal.')); });

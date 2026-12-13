// Same name in more than one place: add the nearest NOAA station's name, then a number if still the same.
export function disambiguate(out) {
  const by = {};
  for (const s of out) (by[s.name.toLowerCase()] ||= []).push(s);
  for (const list of Object.values(by)) {
    if (list.length < 2) continue;
    for (const s of list) { const st = s.tide_station || s.current_station; s.near = st ? st.name.split(/[,(]/)[0].trim() : null; }
    const seen = {};
    for (const s of list) { const k = s.near || ''; seen[k] = (seen[k] || 0) + 1; }
    const n = {};
    for (const s of list) { const k = s.near || ''; if (seen[k] > 1) { n[k] = (n[k] || 0) + 1; s.near = (s.near ? s.near + ' ' : '') + '#' + n[k]; } }
    for (const s of list) if (s.near) s.name = `${s.name} (near ${s.near})`.replace('(near #', '(#');
    for (const s of list) delete s.near;
  }
  return out;
}

// The order of the Hot Map's lists (Top spots, My spots, the plain list and
// the zones), kept apart from the page so it can be tested.
//
// Best first: by the score at the hour shown, highest first; then the nearer
// place (to the visitor when they have shared their position on this visit,
// otherwise to the centre of the map view: never A to Z, red team P11);
// the name only breaks a tie of the same score at the same distance. Near
// me: nearest first, then by score, then by name. Items are { s: score or
// null, d: miles or null, name }; a place not rated sorts below every rated
// one.
export function compareBy(mode) {
  return (a, b) => {
    const s = (b.s ?? -1) - (a.s ?? -1);
    const d = a.d != null && b.d != null ? a.d - b.d : a.d != null ? -1 : b.d != null ? 1 : 0;
    return (mode === 'near' ? d || s : s || d) || a.name.localeCompare(b.name);
  };
}

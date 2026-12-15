// The order of the Hot Map's lists (Top spots, My spots, the plain list and
// the zones), kept apart from the page so it can be tested.
//
// Best first: by the score at the hour shown, highest first; then, when the
// visitor has shared their position on this visit, the nearer place; then
// by name, only as the last tie-break. Near me: nearest first, then by
// score, then by name. Items are { s: score or null, d: miles or null,
// name }; a place not rated sorts below every rated one.
export function compareBy(mode) {
  return (a, b) => {
    const s = (b.s ?? -1) - (a.s ?? -1);
    const d = a.d != null && b.d != null ? a.d - b.d : a.d != null ? -1 : b.d != null ? 1 : 0;
    return (mode === 'near' ? d || s : s || d) || a.name.localeCompare(b.name);
  };
}

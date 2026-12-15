// Fishing and forecast words, explained on tap (red team P27: a newcomer met
// "drop-off", "on the flood", wave "period" and "PSU" with nothing to say
// what they mean). The word itself becomes a small button; tapping it opens
// one short plain definition beside it. Nothing else changes in the text.
// Shared by the Hot Map and the plain Bay report page.

export const GLOSS = {
  'drop-off': ['Drop-off', 'Where the bottom gets deeper quickly over a short distance, such as the edge of a channel. On the map it means NOAA’s chart shows a big change in depth close by.'],
  flood: ['Flood', 'The tidal current running in, up the Bay and up the rivers, as the tide comes in. It has nothing to do with a flood warning.'],
  ebb: ['Ebb', 'The tidal current running out, down the Bay toward the ocean, as the tide goes out.'],
  slack: ['Slack water', 'The short time between flood and ebb when the tidal current is weak or stops before it turns.'],
  period: ['Wave period', 'The number of seconds between one wave and the next. At the same height, a shorter period means steeper, choppier waves.'],
  PSU: ['PSU (salinity)', 'How salty the water is, in practical salinity units, close to parts per thousand. Fresh water is 0 and the open ocean about 35.'],
};
// The words as they appear in the page's text, and the entry each opens.
const FORMS = { 'drop-off': 'drop-off', flood: 'flood', flooding: 'flood', ebb: 'ebb', ebbing: 'ebb', slack: 'slack', period: 'period', PSU: 'PSU' };
const RE = /\b(drop-off|flooding|flood|ebbing|ebb|slack|period|PSU)\b/gi;

export function termButton(h, word, key = FORMS[word] || FORMS[word.toLowerCase()]) {
  return h('button', { type: 'button', class: 'term', 'data-term': key, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: `What is ${GLOSS[key][0].toLowerCase()}?` }, word);
}

// Text parts (strings and elements) with the first use of each word in them
// made into a term button. Elements are left as they are.
export function withTerms(h, parts) {
  const seen = new Set(), out = [];
  for (const part of [].concat(parts)) {
    if (typeof part !== 'string') { out.push(part); continue; }
    let last = 0;
    for (const m of part.matchAll(RE)) {
      const key = FORMS[m[1]] || FORMS[m[1].toLowerCase()];
      // PSU is matched only in capitals; "period" only as the wave word.
      if (!key || seen.has(key) || (key === 'PSU' && m[1] !== 'PSU')) continue;
      seen.add(key);
      out.push(part.slice(last, m.index), termButton(h, m[1], key)); last = m.index + m[0].length;
    }
    out.push(part.slice(last));
  }
  return out.filter(x => x !== '');
}

// One small box at a time, next to the word tapped. It closes on a second
// tap, a tap elsewhere, Escape, or scrolling.
let box = null, from = null;
function close() {
  if (!box) return;
  box.remove(); box = null;
  if (from) { from.setAttribute('aria-expanded', 'false'); from = null; }
}
export function initGlossary(h) {
  if (window.__nvrGloss) return; window.__nvrGloss = true;
  document.addEventListener('click', e => {
    const t = e.target.closest?.('button.term[data-term]');
    if (!t) { if (box && !box.contains(e.target)) close(); return; }
    e.preventDefault(); e.stopPropagation();
    if (from === t) return close();
    close();
    const [title, text] = GLOSS[t.dataset.term] || [];
    if (!title) return;
    const x = h('button', { type: 'button', class: 'gx', 'aria-label': 'Close' }, '×');
    x.addEventListener('click', ev => { ev.stopPropagation(); const back = from; close(); back?.focus(); });
    box = h('div', { id: 'gloss', role: 'dialog', 'aria-label': title }, x, h('strong', title), h('p', text));
    document.body.append(box);
    from = t; t.setAttribute('aria-expanded', 'true');
    // Below the word, or above it near the foot of the screen; inside the screen.
    const r = t.getBoundingClientRect(), bw = Math.min(300, innerWidth - 16);
    box.style.width = `${bw}px`;
    box.style.left = `${Math.max(8, Math.min(innerWidth - bw - 8, r.left + r.width / 2 - bw / 2))}px`;
    const bh = box.offsetHeight;
    box.style.top = `${r.bottom + 6 + bh > innerHeight - 8 ? Math.max(8, r.top - 6 - bh) : r.bottom + 6}px`;
    x.focus({ preventScroll: true });
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && box) { const back = from; close(); back?.focus(); } });
  addEventListener('scroll', close, true);
  addEventListener('resize', close);
}

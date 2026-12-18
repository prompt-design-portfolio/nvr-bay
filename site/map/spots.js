// How many of The First 1,000 spots are still open, for the sign-up panel
// and the join bar (Corey, 18 Dec 2026). The number comes from spots.json,
// which the scheduled job writes: { "open": <number>, "updated": <time> }.
// A file that is missing, more than 24 hours old or not in that shape gives
// no number at all, never a guess: the page then shows the offer without one.
export const SPOTS_MAX_AGE = 24 * 3600e3;
const FUTURE_SLACK = 10 * 60e3;

// The file's contents, checked: { open, updated } or null.
export function readSpots(obj, now = Date.now()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const { open, updated } = obj;
  if (!Number.isInteger(open) || open < 0 || open > 100000) return null;
  if (typeof updated !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(updated)) return null;
  const t = Date.parse(updated);
  const at = typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(t) || !Number.isFinite(at)) return null;
  if (at - t > SPOTS_MAX_AGE || t - at > FUTURE_SLACK) return null;
  return { open, updated };
}

// The one line shown beside the join button and in the sign-up panel.
export function spotsLine(s) {
  return s.open > 0 ? `${s.open.toLocaleString('en-US')} of The First 1,000 spots open` : 'The First 1,000 is full. Join the list for the drop.';
}

// Fetch spots.json; any failure is no number (null), never an error.
export async function loadSpots(fetchFn = globalThis.fetch, now = () => Date.now()) {
  try {
    const res = await fetchFn('./spots.json', { cache: 'no-cache' });
    if (!res || !res.ok) return null;
    return readSpots(await res.json(), typeof now === 'function' ? now() : now);
  } catch { return null; }
}

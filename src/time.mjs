// Time helpers. Every source time is read as UTC; everything shown is in
// Maryland time (America/New_York), worked out by the computer's time-zone
// tables, never by a fixed offset.
export const TZ = 'America/New_York';

const partsOf = (date, opts) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', ...opts })
  .formatToParts(date).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));

// "2026-12-13" for the Maryland calendar day of a moment.
export function mdDate(date) {
  const p = partsOf(date, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}

// Minutes the Maryland clock is ahead of UTC at that moment (−300 or −240).
export function mdOffset(date) {
  const p = partsOf(date, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// The moment Maryland's day "2026-12-13" starts.
export function mdMidnight(day) {
  const [y, m, d] = day.split('-').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, 5));
  return new Date(Date.UTC(y, m - 1, d) - mdOffset(guess) * 60000);
}

export const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// "10:42 am"
export function fmtTime(date) {
  const p = partsOf(date, { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' });
  return `${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()}`;
}

// "Sun 13 Dec"
export function fmtDay(date) {
  const p = partsOf(date, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

// "Sun 13 Dec, 10:42 am"
export const fmtWhen = date => `${fmtDay(date)}, ${fmtTime(date)}`;

// Maryland time with its offset, for records: 2026-12-13T04:15:00-05:00
export function mdStamp(date) {
  const off = mdOffset(date);
  const local = new Date(date.getTime() + off * 60000).toISOString().slice(0, 19);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

// CO-OPS wants "yyyyMMdd HH:mm" in the time zone asked for; we always ask GMT.
export const coopsTime = date => date.toISOString().slice(0, 16).replace(/-/g, '').replace('T', ' ');

// CO-OPS answers "2026-12-13 04:36" in GMT when asked for GMT.
export const fromCoops = t => new Date(t.replace(' ', 'T') + ':00Z');

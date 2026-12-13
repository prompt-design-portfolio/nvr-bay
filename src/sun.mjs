// Sunrise, sunset and the moon, worked out by formula (no source to fetch).
// Sun: the standard sunrise equation (about a minute of accuracy at these
// latitudes). Moon: days since a known new moon, giving the phase name and
// the share lit. Both are tested against an independent library.
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const J2000 = Date.UTC(2000, 0, 1, 12);
const fromJ = j => new Date(J2000 + (j - 2451545.0) * 86400000);

// day "2026-12-13" (the Maryland date), lat and lon in degrees (east positive).
export function sunTimes(day, lat, lon) {
  const [y, m, d] = day.split('-').map(Number);
  const n = Math.round((Date.UTC(y, m - 1, d, 12) - J2000) / 86400000);
  const Jstar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * Jstar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const L = (M + C + 180 + 102.9372) % 360;
  const Jt = 2451545.0 + Jstar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * L));
  const sinD = Math.sin(rad(L)) * Math.sin(rad(23.4397));
  const cosD = Math.cos(Math.asin(sinD));
  const cosW = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * sinD) / (Math.cos(rad(lat)) * cosD);
  if (cosW > 1 || cosW < -1) return null;
  const w = deg(Math.acos(cosW));
  return { rise: fromJ(Jt - w / 360), set: fromJ(Jt + w / 360) };
}

const SYNODIC = 29.530588853;
const KNOWN_NEW = Date.UTC(2000, 0, 6, 18, 14);
const NAMES = [
  [1.0, 'New moon'], [6.4, 'Waxing crescent'], [8.4, 'First quarter'], [13.8, 'Waxing gibbous'],
  [15.8, 'Full moon'], [21.1, 'Waning gibbous'], [23.1, 'Last quarter'], [28.5, 'Waning crescent'], [99, 'New moon'],
];

export function moon(at) {
  const age = (((at.getTime() - KNOWN_NEW) / 86400000) % SYNODIC + SYNODIC) % SYNODIC;
  const lit = (1 - Math.cos(2 * Math.PI * age / SYNODIC)) / 2;
  return { age, lit, name: NAMES.find(([lim]) => age < lim)[1] };
}

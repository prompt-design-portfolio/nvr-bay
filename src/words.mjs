// Every sentence the report can say. Wording comes only from here, filled
// with the sources' own numbers. No fishing predictions, nothing about where
// fish are, and never a word saying conditions are safe or good.
import { fmtTime, fmtWhen } from './time.mjs';

export const FOOTER = 'Not for navigation. Check the official marine forecast before you go.';
export const CREDITS = 'Data: NOAA National Ocean Service (tides and currents), NOAA National Data Buoy Center, National Weather Service, U.S. Geological Survey (provisional data, subject to revision). Sun and moon worked out by NVR. Times are Maryland time.';

// Words that must never appear in anything the report publishes.
export const NEVER = [/\bsafe\b/i, /\bgood day\b/i, /\bgreat day\b/i, /\bbite\b/i, /\bbiting\b/i, /\bhot spot/i, /\bfish (are|will)\b/i, /\bfeeding\b/i, /\bbest time\b/i, /\bcalm enough\b/i];
// Words that must not appear on a no-targeting day, apart from the season line itself.
export const ROCKFISH = [/rockfish/i, /striper/i, /striped ?bass/i, /#rock/i];

const f1 = n => (Math.round(n * 10) / 10).toFixed(1);
export const fmtNum = (n, dp = 1) => Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

export const notReporting = (lastGood) => lastGood ? `not reporting since ${fmtWhen(new Date(lastGood))}` : 'not reporting';

export const water = (v, station) => `Water ${f1(v.value)}°F at ${station}, ${fmtTime(v.at)}`;
export function trend(diff, span) {
  if (diff === null) return `no reading from ${span} ago to compare`;
  const d = Math.round(diff);
  if (d === 0) return `about the same as ${span} ago`;
  return `${Math.abs(d)}° ${d < 0 ? 'colder' : 'warmer'} than ${span} ago`;
}
export function wind(v, station) {
  const dir = v.dir ? `${v.dir} ` : '';
  const gust = v.gust != null ? `, gusts ${f1(v.gust)} kn` : '';
  return `Wind ${dir}${f1(v.speed)} kn${gust} at ${station}, ${fmtTime(v.at)}`;
}
export const pressure = (v, station) => `Pressure ${f1(v.value)} mb at ${station}`;
export const salinity = (v, station) => `Salinity ${fmtNum(v.value, 1)} PSU at ${station}, ${fmtTime(v.at)}`;
export const waves = (v, station) => `Waves ${f1(v.value)} ft at ${station}, ${fmtTime(v.at)}`;
export const oxygen = (v, station) => `Dissolved oxygen ${f1(v.value)} mg/L at ${station}, ${fmtTime(v.at)}`;
export const turbidity = (v, station) => `Turbidity ${fmtNum(v.value, 1)} FTU at ${station}, ${fmtTime(v.at)}`;

// The day's predicted tides, in order: valid all day, whenever it is read.
export function tideDay(events, station) {
  if (!events.length) return `No tide prediction for ${station} today`;
  return `Tides at ${station}: ` + events.map(e => `${e.type} ${fmtTime(e.at)}`).join(', ');
}

// The Weather Service's wind for the coming daytime period, in its own words:
// the first sentence that mentions wind, from the first period that is not a
// night. Nothing is reworded; with no such sentence there is no line.
export function forecastWind(forecast) {
  if (!forecast?.ok) return null;
  const p = forecast.periods.find(x => !/night|overnight/i.test(x.name));
  if (!p) return null;
  const s = String(p.text).split(/(?<=\.)\s+/).find(x => /\bwinds?\b/i.test(x));
  return s ? { period: p.name, text: s.trim() } : null;
}
export const tideEvent = e => `${e.type === 'high' ? 'High' : 'Low'} ${fmtTime(e.at)}, ${f1(e.ft)} ft`;
export function levelVsPrediction(diff, at) {
  const d = Math.round(diff * 10) / 10;
  if (d === 0) return `Water level as predicted at ${fmtTime(at)}`;
  return `Water level ${Math.abs(d).toFixed(1)} ft ${d > 0 ? 'above' : 'below'} the prediction at ${fmtTime(at)}`;
}
export const river = (v, name) => `${name}: ${fmtNum(v.value, 0)} cubic feet a second at ${fmtTime(v.at)}${v.provisional ? ' (provisional)' : ''}`;
export const sun = s => s ? `Sunrise ${fmtTime(s.rise)}, sunset ${fmtTime(s.set)}` : 'Sunrise and sunset not available';
export const moonLine = m => `${m.name}, ${Math.round(m.lit * 100)}% lit`;
export const disagree = (other, diffText) => `differs from ${other} by ${diffText}; both shown as reported`;
export const converted = 'converted from NDBC\'s metric units';
export const convertedLength = 'converted from metres';

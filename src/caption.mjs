// The Instagram caption, from a fixed template filled with the report's
// lines. At most five hashtags, from a fixed list. On a no-targeting day no
// rockfish word or hashtag appears, apart from the season line itself.
import crypto from 'node:crypto';
import { FOOTER } from './words.mjs';
import { isCancel } from '../site/when.js';

const TAGS_ALWAYS = ['#ChesapeakeBay', '#MarylandFishing', '#NVRBaits', '#BayReport'];
const TAG_ROCKFISH = '#Rockfish';

export function hashtags(report) {
  const allOpen = report.regions.every(r => r.season.status === 'open');
  return allOpen ? [...TAGS_ALWAYS, TAG_ROCKFISH] : TAGS_ALWAYS;
}

// address: where the full report lives, printed only once the owners' page
// on nvrbaits.com is open to the public (config page_address).
export function caption(report, { address = '' } = {}) {
  const out = [report.title + '.'];
  // Each warning's headline once. The Weather Service sends one alert per
  // area, often with the same headline, and the headline does not name the
  // area, so the same line would print several times (six times for one Gale
  // Watch on 26 Dec 2026). A cancellation is not a warning.
  const headlines = [...new Set((report.alerts || []).filter(x => !isCancel(x)).map(a => a.headline))];
  for (const line of headlines) out.push(`⚠️ ${line}`);
  if (!report.alerts) out.push('⚠️ The Weather Service advisories could not be read: check weather.gov before you go.');
  out.push('');
  for (const r of report.regions) {
    out.push(`${r.name}: ${r.lines.water}. ${r.lines.tide}.${r.lines.forecast_wind ? ` ${r.lines.forecast_wind}` : ''}`);
  }
  out.push('');
  const seasonLines = [...new Set(report.regions.map(r => r.season.line))];
  if (seasonLines.length === 1) out.push(seasonLines[0]);
  else for (const r of report.regions) out.push(`${r.name}: ${r.season.line}`);
  out.push('', FOOTER);
  if (address) out.push(`Full report and sources: ${address}`);
  out.push('', hashtags(report).join(' '));
  return out.join('\n');
}

// A fingerprint of exactly what would be posted: the image and the caption.
export function fingerprint(image, cap) {
  return crypto.createHash('sha256').update(image).update('\n--\n').update(cap).digest('hex');
}

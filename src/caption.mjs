// The Instagram caption, from a fixed template filled with the report's
// lines. At most five hashtags, from a fixed list. On a no-targeting day no
// rockfish word or hashtag appears, apart from the season line itself.
import crypto from 'node:crypto';
import { FOOTER } from './words.mjs';

export const PAGE_URL = 'https://prompt-design-portfolio.github.io/nvr-bay/';
const TAGS_ALWAYS = ['#ChesapeakeBay', '#MarylandFishing', '#NVRBaits', '#BayReport'];
const TAG_ROCKFISH = '#Rockfish';

export function hashtags(report) {
  const allOpen = report.regions.every(r => r.season.status === 'open');
  return allOpen ? [...TAGS_ALWAYS, TAG_ROCKFISH] : TAGS_ALWAYS;
}

export function caption(report) {
  const out = [report.title + '.'];
  for (const a of report.alerts || []) out.push(`⚠️ ${a.headline}`);
  if (!report.alerts) out.push('⚠️ The Weather Service advisories could not be read: check weather.gov before you go.');
  out.push('');
  for (const r of report.regions) {
    out.push(`${r.name}: ${r.lines.water}. ${r.lines.tide}. ${r.lines.wind}.`);
  }
  out.push('');
  const seasonLines = [...new Set(report.regions.map(r => r.season.line))];
  if (seasonLines.length === 1) out.push(seasonLines[0]);
  else for (const r of report.regions) out.push(`${r.name}: ${r.season.line}`);
  out.push('', FOOTER, `Full report and sources: ${PAGE_URL}`, '', hashtags(report).join(' '));
  return out.join('\n');
}

// A fingerprint of exactly what would be posted: the image and the caption.
export function fingerprint(image, cap) {
  return crypto.createHash('sha256').update(image).update('\n--\n').update(cap).digest('hex');
}

// The striped bass season calendar, read from Maryland DNR's own regulations
// page by a script, no AI (owners, 14 Dec 2026). Only the rows where DNR says
// the rule covers "All areas" are taken, for the three Maryland Bay regions;
// a rule that changes by stretch of water (March to May) is left out, so the
// map says "check Maryland DNR" on those days rather than guess. The tidal
// Potomac mainstem is the Potomac River Fisheries Commission's, so it is never
// filled in here. Periods an owner entered in NVR HQ are kept as they are; if
// one disagrees with DNR's, the report shows "check DNR" for that day.
// If the page cannot be read, or reads differently from what this expects,
// the calendar's periods are left unchanged and the reason is recorded.
//
// Only Maryland DNR's periods are touched (owners' Stage 1 plan, 17 Dec
// 2026): a period another agency's (PRFC, VMRC: `agency` set) is the owners'
// own entry and is kept exactly as it is, and the periods read here cover
// only the parts of the Bay that follow Maryland DNR. The automatic periods
// carry no `agency` field: a period without one is Maryland DNR's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { periodAgency, DEFAULT_AGENCY } from './season.mjs';

export const DNR_PAGE = 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx';
export const AUTO_BY = 'Maryland DNR page (automatic)';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const M = '(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)';
const DATE_RANGE = new RegExp(`\\b${M}\\.?\\s*(\\d{1,2})\\s*[\\u2013\\u2014-]\\s*${M}\\.?\\s*(\\d{1,2})\\b`, 'gi');
const MAIN = 'Chesapeake Bay and Tidal Tributaries';
const FLATS = 'Susquehanna Flats, Lower Susquehanna River, and Northeast River';
const END = 'For regulations for the Potomac';

// The page's text, without tags, scripts or runs of white space.
export function pageText(html) {
  const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&ndash;/g, '\u2013').replace(/&mdash;/g, '\u2014').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, '’');
  return decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/[​﻿]/g, '').replace(/\s+/g, ' ').trim();
}

const pad = n => String(n).padStart(2, '0');
function validDay(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }

// One table's rows: dates, and what the row says.
function rows(segment, year) {
  const hits = [...segment.matchAll(DATE_RANGE)];
  return hits.map((h, i) => {
    const [, m1, d1, m2, d2] = h;
    const a = MONTHS[m1.toLowerCase()], b = MONTHS[m2.toLowerCase()];
    const body = segment.slice(h.index + h[0].length, i + 1 < hits.length ? hits[i + 1].index : undefined).trim();
    if (!validDay(year, a, +d1) || !validDay(year, b, +d2)) return { bad: h[0] };
    const from = `${year}-${pad(a)}-${pad(d1)}`, to = `${year}-${pad(b)}-${pad(d2)}`;
    // Only DNR's exact whole-Bay sentences count, and never a row that also
    // names an exception or a part of the Bay anywhere in it.
    const carve = /\b(except|excluding|exclud|other than|but not|off limits|upstream|downstream|portion|part of|waters of|river|creek|sound|flats|line from|line drawn)\b/i;
    let status = null;
    if (/^All areas open to catch and release fishing only\.\s/i.test(body + ' ') && /\bNo harvest\b/i.test(body) && !carve.test(body) && !/\bclosed\b/i.test(body)) status = 'catch-and-release';
    else if (/^All areas closed to striped bass fishing\.\s/i.test(body + ' ') && /\bNo targeting\b/i.test(body) && !carve.test(body)) status = 'no-targeting';
    else if (/^All areas open\.\s/i.test(body + ' ') && !carve.test(body) && !/\b(closed|catch and release|no harvest)\b/i.test(body)) status = 'open';
    return { from, to, status, all: status !== null };
  });
}

// DNR's page -> { year, periods } or { error }.
export function parseDnr(html) {
  const t = pageText(html);
  if (!/Maryland Department of Natural Resources/i.test(t) || !/striped bass/i.test(t)) return { error: 'DNR\u2019s site did not send its striped bass page (it may have blocked the automatic read).' };
  const years = [...t.matchAll(/\b(20\d\d) striped bass regulations\b/gi)].map(m => +m[1]);
  if (!years.length) return { error: 'The page no longer says which year its rules are for.' };
  if (new Set(years).size > 1) return { error: `The page names more than one year (${[...new Set(years)].join(', ')}); it may be part way through an update.` };
  const year = years[0];
  const i = t.indexOf(MAIN), j = t.indexOf(FLATS, i + 1), k = t.indexOf(END, j + 1);
  if (i < 0 || j < 0 || k < 0) return { error: 'The page’s two Bay tables could not be found; it may have changed.' };
  const main = rows(t.slice(i + MAIN.length, j), year), flats = rows(t.slice(j + FLATS.length, k), year);
  if (main.some(r => r.bad) || flats.some(r => r.bad)) return { error: `A date on the page could not be read (${[...main, ...flats].find(r => r.bad).bad}).` };
  if (main.length < 5 || flats.length < 5) return { error: 'The page lists fewer periods than expected; it may have changed.' };
  // Each table's rows must run from 1 January to 31 December, in order,
  // without gaps or overlaps (a third table read into the Flats breaks this).
  const day = s => Date.parse(s + 'T00:00:00Z');
  for (const [name, tb] of [['main', main], ['Susquehanna Flats', flats]]) {
    if (tb[0].from !== `${year}-01-01` || tb.at(-1).to !== `${year}-12-31`) return { error: `The ${name} table does not cover the whole year.` };
    for (let n = 1; n < tb.length; n++) if (day(tb[n].from) - day(tb[n - 1].to) !== 86400000) return { error: `The ${name} table has a gap or overlap after ${tb[n - 1].to}.` };
  }
  const periods = [];
  for (const r of main) {
    if (!r.all || !r.status) continue;
    // The Upper Bay holds the Susquehanna Flats, so it is filled in only where the Flats table says the same.
    const over = flats.filter(f => f.from <= r.to && r.from <= f.to);
    const same = over.length === 1 && over[0].from === r.from && over[0].to === r.to && over[0].status === r.status;
    periods.push({ from: r.from, to: r.to, status: r.status, regions: same ? ['upper', 'middle', 'lower'] : ['middle', 'lower'] });
  }
  if (!periods.length) return { error: 'No whole-Bay periods were found on the page.' };
  return { year, periods };
}

// Merge DNR's periods into the calendar. Owners' own periods stay; earlier
// automatic periods for the same year are replaced, other years kept.
// Maryland time with its offset, never the server's UTC clock.
export function mdStamp(d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' }).formatToParts(d);
  const g = t => f.find(x => x.type === t)?.value;
  const off = (g('timeZoneName') || 'GMT-05:00').replace('GMT', '') || '+00:00';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}${off}`;
}

// Merge DNR's periods into the calendar. Owners' own periods, and their own
// "checked against DNR" stamp, stay; earlier automatic periods for the same
// year are replaced, other years kept. The automatic read's own record is
// in calendar.auto. `write` is false when nothing worth saving changed (the
// same periods, the same result, already recorded today), so the job does
// not commit the file at every run.
// `mdRegions`: the parts of the Bay that follow Maryland DNR (from
// config/groups/md.json); a period read from DNR's page never names another.
export const MD_DNR_REGIONS = ['upper', 'middle', 'lower'];
export function merge(calendar, parsed, now, mdRegions = MD_DNR_REGIONS) {
  const at = mdStamp(now), today = at.slice(0, 10);
  const cal = { ...calendar, periods: [...(calendar.periods || [])] };
  const prev = calendar.auto || {};
  if (parsed.error) {
    cal.auto = { checked_at: at, ok: false, note: `${parsed.error} The calendar was left as it was.`, source: DNR_PAGE, last_ok_at: prev.ok ? prev.checked_at : prev.last_ok_at || null };
    const write = prev.ok !== false || prev.note !== cal.auto.note || String(prev.checked_at || '').slice(0, 10) !== today;
    return { calendar: write ? cal : calendar, changed: false, write };
  }
  const yr = String(parsed.year);
  const dnrAuto = p => p.auto && periodAgency(p) === DEFAULT_AGENCY;
  const keep = cal.periods.filter(p => !(dnrAuto(p) && p.from.startsWith(yr)));
  const fresh = parsed.periods.map(p => ({ ...p, regions: p.regions.filter(r => mdRegions.includes(r)) })).filter(p => p.regions.length)
    .map(p => ({ ...p, source: DNR_PAGE, auto: true, added_by: AUTO_BY }));
  const key = ps => JSON.stringify(ps.filter(dnrAuto).map(({ from, to, status, regions }) => [from, to, status, regions]).sort());
  const before = cal.periods.filter(p => dnrAuto(p) && p.from.startsWith(yr));
  const changed = key(before) !== key(fresh);
  const old = Object.fromEntries(before.map(p => [`${p.from}|${p.to}|${p.status}|${p.regions}`, p.added_at]));
  cal.periods = [...keep, ...fresh.map(p => ({ ...p, added_at: old[`${p.from}|${p.to}|${p.status}|${p.regions}`] || at }))]
    .sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
  cal.auto = { checked_at: at, ok: true, note: `${parsed.periods.length} whole-Bay periods for ${parsed.year} read from DNR’s page.`, source: DNR_PAGE, last_ok_at: at };
  const write = changed || prev.ok !== true || String(prev.checked_at || '').slice(0, 10) !== today;
  return { calendar: write ? cal : calendar, changed, write };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'season', 'striped-bass.json');
  const calendar = JSON.parse(fs.readFileSync(file, 'utf8'));
  let parsed;
  try {
    const res = await fetch(DNR_PAGE, { headers: { 'user-agent': 'nvr-bay-report' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) parsed = { error: `DNR’s page answered ${res.status}.` };
    else { const html = await res.text(); try { parsed = parseDnr(html); } catch (e) { parsed = { error: `DNR’s page could not be read (${e.message}).` }; } }
  } catch (e) { parsed = { error: `DNR’s page could not be reached (${e.name}).` }; }
  // The parts of the Bay that follow Maryland DNR, from Maryland's group file.
  const mdFile = path.join(root, 'config', 'groups', 'md.json');
  const mdRegions = fs.existsSync(mdFile) ? JSON.parse(fs.readFileSync(mdFile, 'utf8')).regions.filter(r => r.agency === DEFAULT_AGENCY).map(r => r.id) : MD_DNR_REGIONS;
  const out = merge(calendar, parsed, new Date(), mdRegions);
  if (out.write) fs.writeFileSync(file, JSON.stringify(out.calendar, null, 2) + '\n');
  console.log(parsed.error ? `Season calendar unchanged: ${parsed.error}` : `Season calendar ${out.changed ? 'updated' : 'checked, no change'}: ${out.calendar.auto.note}`);
}

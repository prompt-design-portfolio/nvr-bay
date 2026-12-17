// The striped bass season line. It comes only from season/striped-bass.json:
// the whole-Bay periods src/dnr-season.mjs reads each morning from Maryland
// DNR's regulations page (owners, 14 Dec 2026), plus any periods the owners
// enter in NVR HQ. Claude agents never write that file, and this program never
// restates a rule beyond the status and the agency's link.
//
// Each part of the Bay follows one agency (config/agencies.json, owners'
// Stage 1 plan, 17 Dec 2026): Maryland DNR for the Maryland Bay, PRFC for the
// tidal Potomac main stem, VMRC for the Virginia Bay. A period in the
// calendar names its agency (`agency`; a period without one is Maryland
// DNR's, as every period was before) and covers only that agency's parts of
// the Bay: a period with no `regions` means every part of its agency, never
// everywhere. Owners enter the VMRC and PRFC periods; no program writes them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STALE_DAYS = 60;
export const DEFAULT_AGENCY = 'md-dnr';
export const STATUSES = ['open', 'catch-and-release', 'no-targeting'];
// Another agency may also close the season outright (PRFC's summer closure,
// 7 Jul to 20 Aug in 2026; VMRC outside its seasons). Maryland DNR's
// statuses stay the three above: a "closed" period of Maryland DNR's is
// not read.
export const OTHER_STATUSES = [...STATUSES, 'closed'];
export const statusesFor = (agency = DEFAULT_AGENCY) => (agency === DEFAULT_AGENCY ? STATUSES : OTHER_STATUSES);
// Maryland DNR's wording, exactly as it has been since 13 Dec 2026.
export const LINES = {
  open: 'Striped bass: open season under Maryland DNR rules.',
  'catch-and-release': 'Striped bass: catch and release only.',
  'no-targeting': 'Striped bass: no targeting allowed.',
  // No entry for the day, or entries that disagree: no rule is guessed.
  unknown: 'Striped bass: check Maryland DNR\u2019s current rules.',
};

// The agencies, from config/agencies.json (read once).
const AGENCIES_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'agencies.json');
export const AGENCIES = fs.existsSync(AGENCIES_FILE) ? JSON.parse(fs.readFileSync(AGENCIES_FILE, 'utf8')).agencies : {};
const agencyOf = id => {
  const a = AGENCIES[id];
  if (!a) throw new Error(`Unknown agency "${id}" (config/agencies.json).`);
  return a;
};

// The four lines for one agency. Maryland DNR's are LINES exactly.
export function linesFor(agency = DEFAULT_AGENCY) {
  if (agency === DEFAULT_AGENCY) return LINES;
  const a = agencyOf(agency);
  return { ...LINES, open: `Striped bass: open season under ${a.name} rules.`, closed: `Striped bass: closed season under ${a.name} rules.`, unknown: `Striped bass: check ${a.possessive} current rules.` };
}

// The agency's own page: Maryland DNR's from the configuration's links (as
// always), another's from the group's links or config/agencies.json.
export function agencyLink(agency, links = {}) {
  if (agency === DEFAULT_AGENCY) return links.dnr_regulations;
  return links.agencies?.[agency] || agencyOf(agency).link;
}

export const periodAgency = p => p.agency || DEFAULT_AGENCY;

// One region on one Maryland day. The report's striped bass line and the
// Hot Map's gate both come from this, with the same calendar in the same
// update (src/run.mjs keeps the calendar in the report), so a spot card and
// the Report can never say different things: `line` is the one wording per
// region, `link` the agency page it points to.
export function seasonFor(calendar, day, regionId, links, agency = DEFAULT_AGENCY) {
  const lines = linesFor(agency);
  const periods = (calendar?.periods || []).filter(p =>
    statusesFor(agency).includes(p.status) && p.from <= day && day <= p.to &&
    periodAgency(p) === agency && (!p.regions || p.regions.includes(regionId)));
  const statuses = [...new Set(periods.map(p => p.status))];
  if (statuses.length === 1) {
    const p = periods[0];
    return { status: p.status, line: lines[p.status], link: p.source || agencyLink(agency, links), covered: true };
  }
  return {
    status: 'unknown', line: lines.unknown, link: agencyLink(agency, links), covered: false,
    flag: statuses.length > 1 ? `The season calendar has entries that disagree for ${day}.` : `The season calendar has no entry covering ${day}.`,
  };
}

// The calendar's last check against DNR, and whether it is older than 60
// days (owners, 13 Dec 2026): the later of the owners' own "checked" stamp
// and the last good automatic read of DNR's page (owners, 14 Dec 2026).
// An empty calendar always needs a check.
export function calendarAge(calendar, now) {
  const empty = !(calendar?.periods || []).length;
  const seen = [[calendar?.checked_at, calendar?.checked_by || null], [calendar?.auto?.last_ok_at, 'Maryland DNR page (automatic)']]
    .map(([t, by]) => ({ t: t ? new Date(t) : null, at: t, by })).filter(x => x.t && !Number.isNaN(x.t.getTime()))
    .sort((a, b) => b.t - a.t);
  if (!seen.length) return { checked_at: null, by: null, stale: true, empty };
  return { checked_at: seen[0].at, by: seen[0].by, stale: now - seen[0].t > STALE_DAYS * 86400000 || empty, empty };
}

// The same for one agency. Maryland DNR's is calendarAge exactly. Another
// agency's "checked" stamp is the owners' own, kept per agency in
// `checked_by_agency: { vmrc: { at, by } }` (no program reads VMRC's or
// PRFC's pages); `empty` when the calendar has no period of that agency.
export function calendarAgeByAgency(calendar, now, agency = DEFAULT_AGENCY) {
  if (agency === DEFAULT_AGENCY) return calendarAge(calendar, now);
  const empty = !(calendar?.periods || []).some(p => periodAgency(p) === agency);
  const c = calendar?.checked_by_agency?.[agency];
  const t = c?.at ? new Date(c.at) : null;
  if (!t || Number.isNaN(t.getTime())) return { checked_at: null, by: null, stale: true, empty };
  return { checked_at: c.at, by: c.by || null, stale: now - t > STALE_DAYS * 86400000 || empty, empty };
}

// A failed automatic read of DNR's page, as a plain flag for System status
// and the morning digest; null when the last read worked or there is none.
// Only Maryland DNR's page is read automatically.
export function autoReadFlag(calendar) {
  const a = calendar?.auto;
  if (!a || a.ok !== false) return null;
  return `This morning\u2019s automatic read of Maryland DNR\u2019s striped bass page did not work: ${a.note}`;
}

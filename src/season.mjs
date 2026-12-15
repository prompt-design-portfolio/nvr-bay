// The striped bass season line. It comes only from season/striped-bass.json:
// the whole-Bay periods src/dnr-season.mjs reads each morning from Maryland
// DNR's regulations page (owners, 14 Dec 2026), plus any periods the owners
// enter in NVR HQ. Claude agents never write that file, and this program never
// restates a rule beyond the status and DNR's link.
export const STALE_DAYS = 60;
export const STATUSES = ['open', 'catch-and-release', 'no-targeting'];
export const LINES = {
  open: 'Striped bass: open season under Maryland DNR rules.',
  'catch-and-release': 'Striped bass: catch and release only.',
  'no-targeting': 'Striped bass: no targeting allowed.',
  // No entry for the day, or entries that disagree: no rule is guessed.
  unknown: 'Striped bass: check Maryland DNR\u2019s current rules.',
};

// One region on one Maryland day. The report's striped bass line and the
// Hot Map's gate both come from this, with the same calendar in the same
// update (src/run.mjs keeps the calendar in the report), so a spot card and
// the Report can never say different things: `line` is the one wording per
// region, `link` the DNR page it points to.
export function seasonFor(calendar, day, regionId, links) {
  const periods = (calendar?.periods || []).filter(p =>
    STATUSES.includes(p.status) && p.from <= day && day <= p.to &&
    (!p.regions || p.regions.includes(regionId)));
  const statuses = [...new Set(periods.map(p => p.status))];
  if (statuses.length === 1) {
    const p = periods[0];
    return { status: p.status, line: LINES[p.status], link: p.source || links.dnr_regulations, covered: true };
  }
  return {
    status: 'unknown', line: LINES.unknown, link: links.dnr_regulations, covered: false,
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

// A failed automatic read of DNR's page, as a plain flag for System status
// and the morning digest; null when the last read worked or there is none.
export function autoReadFlag(calendar) {
  const a = calendar?.auto;
  if (!a || a.ok !== false) return null;
  return `This morning\u2019s automatic read of Maryland DNR\u2019s striped bass page did not work: ${a.note}`;
}

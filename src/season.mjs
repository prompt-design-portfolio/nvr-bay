// The striped bass season line. It comes only from season/striped-bass.json,
// which the owners keep from Maryland DNR's published rules. Agents never
// write that file, and this program never restates a rule beyond the status
// and DNR's link.
export const STALE_DAYS = 60;
export const STATUSES = ['open', 'catch-and-release', 'no-targeting'];
export const LINES = {
  open: 'Striped bass: open season under Maryland DNR rules.',
  'catch-and-release': 'Striped bass: catch and release only.',
  'no-targeting': 'Striped bass: no targeting allowed.',
  unknown: 'Striped bass: check Maryland DNR for current rules.',
};

// One region on one Maryland day.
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

// Owners' last check of the calendar, and whether it is older than 60 days
// (owners, 13 Dec 2026). An empty calendar always needs a check.
export function calendarAge(calendar, now) {
  const at = calendar?.checked_at ? new Date(calendar.checked_at) : null;
  if (!at || Number.isNaN(at.getTime())) return { checked_at: null, by: null, stale: true, empty: !(calendar?.periods || []).length };
  return { checked_at: calendar.checked_at, by: calendar.checked_by || null, stale: now - at > STALE_DAYS * 86400000 || !(calendar.periods || []).length, empty: !(calendar.periods || []).length };
}

// The three updates a day and where each one is kept in the archive.
//
// The report, the Hot Map's ratings, the forecast and the buoys' last day are
// rebuilt together three times a day, at 4:30 am, 12:30 pm and 7:45 pm
// Maryland time (owners, 15 Dec 2026). 4:30 am is the earliest the Weather
// Service's morning marine forecast is reliably out. GitHub's schedule is in
// UTC and can start late, so it fires each update at both its winter and
// summer UTC time and once more half an hour later; this file decides, from
// Maryland time alone, which update is due, so the extra firings do nothing.
//
// Each update has an id, "2026-12-14T19:45" (the Maryland day and the
// update's time), written into every file it makes, so the page can tell
// when two parts come from different updates.
//
// Archive layout (nothing is ever overwritten):
//   archive/YYYY/MM/DD/                the day's first update, exactly as the
//     raw.json.gz report.json          once-a-day report always wrote it: the
//     caption.txt card.svg card.png    card and caption the social agent posts
//     hot/peaks.json.gz                come only from here
//   archive/YYYY/MM/DD/runs/HHMM/
//     run.json                         every update, the first included
//     raw.json.gz report.json          later updates only (the first's are
//                                      the day's own files above)
//   archive/YYYY/MM/DD/groups/<id>/    another group's updates (Virginia, once
//                                      public), laid out the same way, with no
//                                      card or caption (Maryland's only, D13)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { mdDate, mdOffset, mdStamp, addDays, fmtTime } from './time.mjs';

export const SLOTS = [
  { key: '0430', min: 4 * 60 + 30 },
  { key: '1230', min: 12 * 60 + 30 },
  { key: '1945', min: 19 * 60 + 45 },
];

// Minutes since Maryland midnight on the Maryland clock.
export const mdMinutes = d => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number);
  return h * 60 + m;
};

// The moment the Maryland clock reads `minutes` past midnight on `day`,
// from the computer's time-zone tables (right on the days the clocks change).
export function mdAt(day, minutes) {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  let t = wall - mdOffset(new Date(wall)) * 60000;
  t = wall - mdOffset(new Date(t)) * 60000;
  return new Date(t);
}

const hhmm = key => `${key.slice(0, 2)}:${key.slice(2)}`;

function describe(day, slot) {
  const at = mdAt(day, slot.min);
  return { id: `${day}T${hhmm(slot.key)}`, day, key: slot.key, slot: hhmm(slot.key), at: mdStamp(at), label: fmtTime(at) };
}

// The update due at `now`: the latest one that has started today in
// Maryland, or last night's 7:45 pm before 4:30 am. With the next one, for
// "next update 4:30 am".
// The update with this id ("2026-12-17T19:45"), as slotFor gives it at its
// start; null for an id that is not one of the day's updates.
export function runById(id) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(id || '');
  const slot = m && SLOTS.find(s => hhmm(s.key) === m[2]);
  return slot ? slotFor(mdAt(m[1], slot.min)) : null;
}
export function slotFor(now) {
  const today = mdDate(now), mins = mdMinutes(now);
  const started = SLOTS.filter(s => s.min <= mins);
  const day = started.length ? today : addDays(today, -1);
  const i = started.length ? SLOTS.indexOf(started.at(-1)) : SLOTS.length - 1;
  const nextDay = i === SLOTS.length - 1 ? addDays(day, 1) : day;
  const next = describe(nextDay, SLOTS[(i + 1) % SLOTS.length]);
  return { ...describe(day, SLOTS[i]), next: { id: next.id, at: next.at, label: next.label } };
}

// `group`: Maryland ('md', the default) is the archive's top level, as it
// always was; another group is under groups/<id>/ in each day.
const inGroup = (dir, group) => (!group || group === 'md' ? dir : path.join(dir, 'groups', group));
export function dayDir(root, day, group = 'md') { const [y, m, d] = day.split('-'); return inGroup(path.join(root, 'archive', y, m, d), group); }
export const runDir = (root, run, group = 'md') => path.join(dayDir(root, run.day, group), 'runs', run.key);
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const ls = p => (fs.existsSync(p) ? fs.readdirSync(p) : []);

// Every archived update, oldest first: { id, day, key, dir, report, raw }
// with the paths of its report and raw answers. A day archived before the
// three updates began (13 and 14 Dec 2026) counts as one update, its
// slot worked out from the time its report was made.
export function archivedRuns(root, group = 'md') {
  const out = [];
  const base = path.join(root, 'archive');
  for (const y of ls(base)) for (const m of ls(path.join(base, y))) for (const d of ls(path.join(base, y, m))) {
    const day = `${y}-${m}-${d}`, dir = inGroup(path.join(base, y, m, d), group);
    const runs = ls(path.join(dir, 'runs')).filter(k => fs.existsSync(path.join(dir, 'runs', k, 'run.json')));
    for (const key of runs) {
      const rd = path.join(dir, 'runs', key);
      const own = fs.existsSync(path.join(rd, 'report.json'));
      out.push({ id: `${day}T${hhmm(key)}`, day, key, dir: rd, first: !own,
        report: own ? path.join(rd, 'report.json') : path.join(dir, 'report.json'),
        raw: own ? path.join(rd, 'raw.json.gz') : path.join(dir, 'raw.json.gz') });
    }
    if (!runs.length && fs.existsSync(path.join(dir, 'report.json'))) {
      const made = new Date(readJson(path.join(dir, 'report.json')).generated_at);
      // A report made before 4:30 am belongs to the day it is filed under.
      const s = slotFor(made).day === day ? slotFor(made) : describe(day, SLOTS[0]);
      const preds = path.join(dir, 'hot', 'predictions.json.gz');
      out.push({ id: s.id, day: s.day, key: s.key, dir, first: true, legacy: true,
        report: path.join(dir, 'report.json'), raw: path.join(dir, 'raw.json.gz'), predictions: fs.existsSync(preds) ? preds : null });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export const isArchived = (root, run, group = 'md') => archivedRuns(root, group).some(r => r.id === run.id);
export const latestRun = (root, group = 'md') => archivedRuns(root, group).at(-1) || null;
export const readGz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(p)));

// `node src/runs.mjs --due [--now ISO]`: which update is due and whether it
// is already archived, for the job's first step (no packages needed).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--due')) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const i = process.argv.indexOf('--now');
  const run = slotFor(i > 0 ? new Date(process.argv[i + 1]) : new Date());
  const done = isArchived(root, run);
  console.log(done ? `Update ${run.id} is already in the archive; nothing to do. Next update ${run.next.id}.` : `Update ${run.id} is due.`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `due=${!done}\nrun_id=${run.id}\n`);
}

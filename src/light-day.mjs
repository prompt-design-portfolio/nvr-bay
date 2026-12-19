#!/usr/bin/env node
// The light refresh's history for a day (owners, 18 Dec 2026). Each light
// run keeps its trimmed answers and light files as a GitHub artifact for 3
// days (light-YYYY-MM-DD-HHMM), never as a commit. A full update (normally
// 7:45 pm) collects each finished day's runs into one file,
// archive/YYYY/MM/DD/light.json.gz, inside its own commit: no extra commits
// and nothing in the archive per light run.
//
// The file sits beside the day's update files but is not an update: it
// never makes a runs/<HHMM>/run.json, which is what src/runs.mjs counts.
//
//   node src/light-day.mjs --archive [--now ISO]   (needs GITHUB_TOKEN and GITHUB_REPOSITORY)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dayDir, mdAt } from './runs.mjs';
import { addDays, mdDate } from './time.mjs';
import { LIGHT_SLOTS } from './light.mjs';
import { USER_AGENT } from './sources.mjs';
import { trustedRun } from './light-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DAYS_BACK = 3;
// A day is finished 15 minutes after its last light slot (6:30 pm).
const LAST = LIGHT_SLOTS.at(-1).min;
export const lightDayFile = (root, day) => path.join(dayDir(root, day), 'light.json.gz');

// The last 3 Maryland days whose light runs are over and that have no file yet.
export function daysToCollect(root, now) {
  const today = mdDate(now);
  const out = [];
  for (let i = 0; i < DAYS_BACK; i++) {
    const day = addDays(today, -i);
    if (now.getTime() < mdAt(day, LAST).getTime() + 15 * 60000) continue;
    if (fs.existsSync(lightDayFile(root, day))) continue;
    out.push(day);
  }
  return out;
}

// Writes the day's file from its runs' records, sorted by slot. Never
// overwrites (flag wx): a day already written stays as it was. Returns the
// path, or null when there was nothing to write.
export function writeLightDay(root, day, records) {
  const runs = records.filter(r => r && r.day === day).sort((a, b) => String(a.slot).localeCompare(String(b.slot)));
  if (!runs.length) return null;
  const file = lightDayFile(root, day);
  if (fs.existsSync(file)) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ format: 'nvr-light-day/1', day, runs })), { flag: 'wx' });
  return file;
}

// `artifacts(day)` gives that day's light records (each artifact's
// .json.gz, read). Injected in the tests; GitHub's API in the job.
export async function collect({ root = ROOT, now = new Date(), artifacts }) {
  const written = [];
  for (const day of daysToCollect(root, now)) {
    const records = await artifacts(day);
    const f = writeLightDay(root, day, records);
    written.push({ day, runs: records.length, file: f && path.relative(root, f) });
  }
  return written;
}

// The day's light-<day>-<HHMM> artifacts, from GitHub, newest of each name,
// taken only from the light refresh's own trusted runs (light-site.mjs
// trustedRun: this repository's, on main): any run, a fork's pull request's
// too, can upload an artifact of that name. The light runs are listed once.
export function githubArtifacts({ token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY, fetchImpl = fetch } = {}) {
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are needed.');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': USER_AGENT };
  let trusted = null;
  const lightRuns = async () => {
    if (trusted) return trusted;
    // 13 runs a day: the newest 100 cover the 3 days the artifacts are kept.
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/light.yml/runs?branch=main&per_page=100`, { headers, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for the light refresh's runs`);
    trusted = new Set(((await res.json()).workflow_runs || []).filter(r => trustedRun(r, repo)).map(r => r.id));
    return trusted;
  };
  return async day => {
    const records = [];
    const runs = await lightRuns();
    for (const s of LIGHT_SLOTS) {
      const name = `light-${day}-${s.key}`;
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/artifacts?name=${name}&per_page=10`, { headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${name}`);
      const art = ((await res.json()).artifacts || []).filter(a => a.name === name && !a.expired && runs.has(a.workflow_run?.id)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      if (!art) continue;
      const zr = await fetchImpl(`https://api.github.com/repos/${repo}/actions/artifacts/${art.id}/zip`, { headers, redirect: 'follow', signal: AbortSignal.timeout(60000) });
      if (!zr.ok) throw new Error(`GitHub answered ${zr.status} for ${name}'s download`);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'light-'));
      try {
        fs.writeFileSync(path.join(tmp, 'a.zip'), Buffer.from(await zr.arrayBuffer()));
        execFileSync('unzip', ['-q', '-o', path.join(tmp, 'a.zip'), '-d', path.join(tmp, 'x')]);
        for (const f of fs.readdirSync(path.join(tmp, 'x'), { recursive: true })) {
          if (String(f).endsWith('.json.gz')) records.push(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(tmp, 'x', String(f))))));
        }
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    return records;
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--archive')) {
  const i = process.argv.indexOf('--now');
  const now = i > 0 ? new Date(process.argv[i + 1]) : new Date();
  const done = await collect({ now, artifacts: githubArtifacts() });
  if (!done.length) console.log('No finished day is waiting for its light history.');
  for (const d of done) console.log(d.file ? `${d.day}: ${d.runs} light runs saved in ${d.file}.` : `${d.day}: no light runs kept for it; nothing written.`);
}

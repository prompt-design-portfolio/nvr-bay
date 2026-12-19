#!/usr/bin/env node
// The live site, for the light refresh (owners, 18 Dec 2026). The light job
// rebuilds nothing: it downloads the exact site the last publish uploaded
// (each full update, code publish and light refresh keeps its upload for 3
// days) and adds only data/live*.json. It takes a download only when the
// files that carry the update's id match the live page's byte for byte, so
// it can never put back an older report, older ratings or an older forecast.
//
//   node src/light-site.mjs --find DIR    download the live site into DIR (fails if none matches)
//   node src/light-site.mjs --check DIR   DIR still matches the live page (fails if not)
//   node src/light-site.mjs --carry DIR   a code publish: copy the live page's data/live*.json
//                                          into DIR when each sits on DIR's own update
//
// --find needs GITHUB_TOKEN and GITHUB_REPOSITORY (the job gives both).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listGroups } from './groups.mjs';
import { USER_AGENT } from './sources.mjs';
import { FORMAT, liveFileOf } from './light.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PAGE = 'https://prompt-design-portfolio.github.io/nvr-bay/';
// The workflows that publish the site, and how many of their uploads are
// tried, newest first.
export const PUBLISHERS = ['bay-report.yml', 'pages.yml', 'light.yml'];
export const MAX_TRIES = 6;

// Only this repository's own runs on main, started by a schedule, a dispatch
// or a push to main, are trusted: a run from a fork's pull request (which can
// run a changed copy of a workflow) can upload an artifact of the same name,
// and its files are never published or saved.
export const TRUSTED_EVENTS = ['schedule', 'workflow_dispatch', 'push'];
export const trustedRun = (run, repo) => !!run && !!repo && run.head_branch === 'main' && TRUSTED_EVENTS.includes(run.event)
  && String(run.head_repository?.full_name || '').toLowerCase() === String(repo).toLowerCase();

// The files that name the update, for each public group: its report, its
// ratings' index and its forecast's meta.json. Maryland's are always
// compared; another group's when the downloaded site has them.
export function idFiles(groups) {
  return groups.filter(g => g.public === true).flatMap(g => {
    const f = g.files || {};
    const list = [f.report, f.ratings && `${f.ratings}/index.json`, f.forecast && `${f.forecast}/meta.json`].filter(Boolean);
    return list.map(rel => ({ rel, required: g.id === 'md' }));
  });
}

// A fresh copy from the live page, never a cached one.
export async function livePageFile(rel, { page = PAGE, fetchImpl = fetch, now = Date.now() } = {}) {
  const res = await fetchImpl(`${page}${rel}?t=${now}`, { headers: { 'User-Agent': USER_AGENT, 'Cache-Control': 'no-cache', Pragma: 'no-cache' }, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`the live page answered ${res.status} for ${rel}`);
  return Buffer.from(await res.arrayBuffer());
}

// Whether the site in `dir` is the one live now: { ok, why }.
export async function matchesLive(dir, { groups = listGroups(ROOT), ...opts } = {}) {
  for (const { rel, required } of idFiles(groups)) {
    const file = path.join(dir, rel);
    const have = fs.existsSync(file);
    if (!have && !required) continue;
    if (!have) return { ok: false, why: `${rel} is not in the download` };
    const live = await livePageFile(rel, opts);
    if (!live) return { ok: false, why: `${rel} is not on the live page` };
    if (!live.equals(fs.readFileSync(file))) return { ok: false, why: `${rel} differs from the live page's` };
  }
  return { ok: true };
}

// A code publish (pages.yml) carries the light files forward: each group's
// live file is copied from the live page into `dir` only when it sits on the
// same full update as `dir`'s own report. Otherwise it is left out, and the
// page shows the update's own readings until the next light refresh.
export async function carryForward(dir, { groups = listGroups(ROOT), ...opts } = {}) {
  const done = [];
  for (const g of groups.filter(x => x.public === true && x.files?.report)) {
    const rel = liveFileOf(g.files.report);
    const reportFile = path.join(dir, g.files.report);
    const runId = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')).run?.id : null;
    let body = null;
    try { body = await livePageFile(rel, opts); } catch (e) { done.push({ group: g.id, kept: false, why: e.message }); continue; }
    if (!body) { done.push({ group: g.id, kept: false, why: `no ${rel} on the live page` }); continue; }
    let live;
    try { live = JSON.parse(body.toString('utf8')); } catch { done.push({ group: g.id, kept: false, why: `${rel} was not readable` }); continue; }
    if (live.format !== FORMAT || !runId || live.base_run !== runId) { done.push({ group: g.id, kept: false, why: `${rel} sits on update ${live.base_run || 'none'}, this publish is ${runId || 'none'}` }); continue; }
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
    done.push({ group: g.id, kept: true, file: rel });
  }
  return done;
}

// GitHub's REST API, with the job's own token.
function github({ token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY, fetchImpl = fetch } = {}) {
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are needed.');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': USER_AGENT };
  const api = async p => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/${p}`, { headers, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${p}`);
    return res.json();
  };
  const download = async (p, file) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/${p}`, { headers, redirect: 'follow', signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${p}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  };
  return { api, download, repo };
}

// Unpacks a github-pages artifact: a zip holding artifact.tar.
export function unpackPages(zip, dir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-'));
  execFileSync('unzip', ['-q', '-o', zip, 'artifact.tar', '-d', tmp]);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-xf', path.join(tmp, 'artifact.tar'), '-C', dir]);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// The newest successful publishes, newest first, that still have their
// github-pages upload: [{ run, artifact }]. Only trusted runs (trustedRun).
export async function candidates(gh) {
  const runs = [];
  for (const wf of PUBLISHERS) {
    try {
      const r = await gh.api(`actions/workflows/${wf}/runs?status=success&branch=main&per_page=10`);
      runs.push(...(r.workflow_runs || []).filter(run => trustedRun(run, gh.repo)));
    } catch (e) { console.log(`${wf}: ${e.message}`); }
  }
  runs.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const out = [];
  for (const run of runs) {
    if (out.length >= MAX_TRIES) break;
    const a = await gh.api(`actions/runs/${run.id}/artifacts?name=github-pages`);
    const art = (a.artifacts || []).find(x => x.name === 'github-pages' && !x.expired);
    if (art) out.push({ run, artifact: art });
  }
  return out;
}

export async function findSite(dir, { gh = github(), ...opts } = {}) {
  const tried = [];
  for (const { run, artifact } of await candidates(gh)) {
    const zip = path.join(os.tmpdir(), `pages-${artifact.id}.zip`);
    try {
      await gh.download(`actions/artifacts/${artifact.id}/zip`, zip);
      unpackPages(zip, dir);
      const m = await matchesLive(dir, opts);
      tried.push(`${run.name} #${run.run_number}: ${m.ok ? 'matches the live page' : m.why}`);
      if (m.ok) return { ok: true, run, tried };
    } catch (e) {
      tried.push(`${run.name} #${run.run_number}: ${e.message}`);
    } finally { fs.rmSync(zip, { force: true }); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: false, tried };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  if (arg('--find')) {
    const r = await findSite(arg('--find'));
    for (const t of r.tried) console.log(`  ${t}`);
    if (!r.ok) { console.error('No uploaded site matches the live page, so nothing is published.'); process.exit(1); }
    console.log(`The live site is the upload of ${r.run.name} #${r.run.run_number} (${r.run.html_url}).`);
  } else if (arg('--check')) {
    const m = await matchesLive(arg('--check'));
    if (!m.ok) { console.error(`The live page changed while this ran (${m.why}), so nothing is published.`); process.exit(1); }
    console.log('The site still matches the live page.');
  } else if (arg('--carry')) {
    for (const d of await carryForward(arg('--carry'))) console.log(d.kept ? `${d.group}: kept ${d.file}` : `${d.group}: left out (${d.why})`);
  } else {
    console.error('Use --find DIR, --check DIR or --carry DIR (see the top of src/light-site.mjs).');
    process.exit(2);
  }
}

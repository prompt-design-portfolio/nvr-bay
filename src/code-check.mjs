// Whether an update can skip the tests (owners, 18 Dec 2026). The tests no
// longer run inside every update: a failing test there stopped three
// updates in a week (16 Dec 7:45 pm, 17 Dec 7:45 pm, 18 Dec 4:30 am), each
// for hours. They run on every push to main that changes the code
// (.github/workflows/checks.yml), and the update always runs main's code:
//
//   checked   main's code is the same as a commit on main whose checks
//             passed: the update runs without running the tests again.
//   (waits)   its checks are still running: wait for them, up to 5 minutes.
//   untested  its checks failed, are still running after 5 minutes, or
//             cannot be read: the update runs the tests itself first, as it
//             always did, and stops if they fail.
//
// "The same code" means no difference outside the data paths below, which
// the update and the trial check write themselves (their saves never start
// checks.yml, so a commit that only saved data has no checks of its own).
// checks.yml's paths-ignore is this same list (a test keeps them equal).
//
// `node src/code-check.mjs` writes mode= and sha= to GITHUB_OUTPUT.
// Needs GITHUB_TOKEN (actions: read) and GITHUB_REPOSITORY.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DATA_PATHS = ['archive', 'site/data', 'season', 'spots', 'site/map/spots.json', 'trial'];
export const CHECKS = 'checks.yml';
export const WAIT_MS = 5 * 60 * 1000;
export const POLL_MS = 20 * 1000;
export const codeSpec = () => ['.', ...DATA_PATHS.map(p => `:(exclude)${p}`)];

// runs: checks.yml runs, newest first, as GitHub lists them ({head_sha,
// status, conclusion}). sameCode(sha): whether that commit's code is the
// code on main. Returns {mode, sha} or {wait: true}.
export function decide(runs, sameCode) {
  const same = new Map();
  const isSame = sha => { if (!same.has(sha)) same.set(sha, sameCode(sha)); return same.get(sha); };
  const mine = runs.find(r => r.status === 'completed' && r.conclusion === 'success' && isSame(r.head_sha));
  if (mine) return { mode: 'checked', sha: mine.head_sha };
  if (runs.some(r => r.status !== 'completed' && isSame(r.head_sha))) return { wait: true };
  return { mode: 'untested', sha: '' };
}

const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });

export function sameCodeIn(root) {
  return sha => {
    if (!/^[0-9a-f]{40}$/.test(sha)) return false;
    if (git(['cat-file', '-e', `${sha}^{commit}`], root).status !== 0
        && git(['fetch', '--quiet', '--depth=1', 'origin', sha], root).status !== 0) return false;
    return git(['diff', '--quiet', sha, 'HEAD', '--', ...codeSpec()], root).status === 0;
  };
}

async function checkRuns(repo, token) {
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${CHECKS}/runs?branch=main&per_page=50`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'nvr-bay-report' } });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for the checks' runs`);
  return (await r.json()).workflow_runs.map(({ head_sha, status, conclusion }) => ({ head_sha, status, conclusion }));
}

export async function choose({ list, sameCode, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = WAIT_MS, pollMs = POLL_MS, log = console.log }) {
  for (let waited = 0; ; waited += pollMs) {
    const d = decide(await list(), sameCode);
    if (!d.wait) return d;
    if (waited >= waitMs) {
      log(`The checks of this code are still running after ${Math.round(waitMs / 60000)} minutes.`);
      const runs = (await list()).filter(r => r.status === 'completed');
      return decide(runs, sameCode);
    }
    if (waited === 0) log('The checks of this code are still running; waiting for them.');
    await sleep(pollMs);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token, GITHUB_OUTPUT: out } = process.env;
  let d;
  try {
    d = await choose({ list: () => checkRuns(repo, token), sameCode: sameCodeIn(root) });
  } catch (e) {
    console.log(`Could not read the checks (${e.message}); running the tests here first.`);
    d = { mode: 'untested', sha: '' };
  }
  if (d.mode === 'checked') console.log(`This code passed its checks (${d.sha.slice(0, 7)}).`);
  if (d.mode === 'untested') console.log('This code has not passed its checks; running the tests here first.');
  if (out) fs.appendFileSync(out, `mode=${d.mode}\nsha=${d.sha}\n`);
}

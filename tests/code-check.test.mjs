// A shorter update (owners, 18 Dec 2026): the tests run on every push to
// main (checks.yml), and an update skips them only when main's code passed
// them; Virginia is built in the background while Maryland's forecast is
// built. Tested on real git folders and real background processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { decide, choose, sameCodeIn, DATA_PATHS } from '../src/code-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const run = (head_sha, status, conclusion = null) => ({ head_sha, status, conclusion });
const ok = sha => run(sha, 'completed', 'success');

test('the code on main runs when the same code passed its checks', () => {
  assert.deepEqual(decide([ok(A), ok(B)], sha => sha === A), { mode: 'checked', sha: A });
  // An older commit with the same code counts (a save of data only has no checks of its own).
  assert.deepEqual(decide([ok(B), ok(A)], sha => sha === A), { mode: 'checked', sha: A });
  // Passed once is enough, even if a later run of the same code failed.
  assert.deepEqual(decide([run(A, 'completed', 'failure'), ok(A)], sha => sha === A), { mode: 'checked', sha: A });
});

test('checks still running: wait; failed or none: the update runs the tests itself', () => {
  assert.deepEqual(decide([run(A, 'in_progress'), ok(B)], sha => sha === A), { wait: true });
  assert.deepEqual(decide([run(A, 'queued'), ok(B)], sha => sha === A), { wait: true });
  // Never an older or other commit's code: only main's own, or the tests first.
  assert.deepEqual(decide([run(A, 'completed', 'failure'), ok(B), ok(C)], sha => sha === A), { mode: 'untested', sha: '' });
  assert.deepEqual(decide([run(A, 'completed', 'cancelled'), ok(C)], () => false), { mode: 'untested', sha: '' });
  assert.deepEqual(decide([], () => true), { mode: 'untested', sha: '' });
});

test('waiting for checks ends when they pass, and gives up after the limit', async () => {
  let n = 0;
  const lists = [[run(A, 'in_progress'), ok(B)], [run(A, 'in_progress'), ok(B)], [ok(A), ok(B)]];
  const d = await choose({ list: async () => lists[Math.min(n++, 2)], sameCode: s => s === A, sleep: async () => {}, waitMs: 60_000, pollMs: 20_000, log: () => {} });
  assert.deepEqual(d, { mode: 'checked', sha: A });
  let slept = 0;
  const d2 = await choose({ list: async () => [run(A, 'in_progress'), ok(B)], sameCode: s => s === A, sleep: async ms => { slept += ms; }, waitMs: 60_000, pollMs: 20_000, log: () => {} });
  assert.deepEqual(d2, { mode: 'untested', sha: '' }, 'still running after the limit: the tests run in the update');
  assert.equal(slept, 60_000, 'never waits longer than the limit');
});

test('"the same code" ignores only the data the update saves, in a one-commit clone as the job has', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-code-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env }).trim();
  const origin = path.join(tmp, 'origin.git'), work = path.join(tmp, 'work');
  g(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  g(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true'); // as GitHub allows fetching a commit by its id
  g(tmp, 'clone', '-q', origin, work);
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), t); };
  const commit = msg => { g(work, 'add', '-A'); g(work, 'commit', '-q', '-m', msg); g(work, 'push', '-q', 'origin', 'HEAD:main'); return g(work, 'rev-parse', 'HEAD'); };
  put('src/a.mjs', 'v1'); put('archive/x.json', '1');
  const checked = commit('code v1');
  for (const p of DATA_PATHS) put(p.includes('.') ? p : `${p}/new.txt`, 'data');
  commit('update: data only');
  // The job's checkout: one commit deep, so the checked commit must be fetched by its id.
  const job = path.join(tmp, 'job');
  g(tmp, 'clone', '-q', '--depth', '1', `file://${origin}`, job);
  assert.equal(sameCodeIn(job)(checked), true, 'a data-only save keeps the same code');
  put('src/a.mjs', 'v2');
  commit('code v2');
  const job2 = path.join(tmp, 'job2');
  g(tmp, 'clone', '-q', '--depth', '1', `file://${origin}`, job2);
  assert.equal(sameCodeIn(job2)(checked), false, 'a code change is different code');
  assert.equal(sameCodeIn(job2)('f'.repeat(40)), false, 'a commit that cannot be fetched is not the same code');
  assert.equal(sameCodeIn(job2)('not-a-sha'), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the other public groups run in the background and the wait ends as they ended', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-groups-'));
  // A copy of the script with a stand-in group run, so nothing is fetched.
  const fake = path.join(tmp, 'tools', 'other-groups.sh');
  fs.mkdirSync(path.dirname(fake), { recursive: true });
  for (const [name, body, want] of [['ok', 'sleep 1; echo built va; exit 0', 0], ['fails', 'echo broke; exit 1', 1]]) {
    const src = fs.readFileSync(path.join(ROOT, 'tools', 'other-groups.sh'), 'utf8');
    fs.writeFileSync(fake, src.replace(/\nfailed=""[\s\S]*$/, `\n${body}\n`));
    const dir = path.join(tmp, name);
    const t0 = Date.now();
    const s = spawnSync('bash', [fake, '--start', dir], { cwd: tmp, encoding: 'utf8' });
    assert.equal(s.status, 0);
    assert.ok(Date.now() - t0 < 900, 'the start step ends at once');
    const w = spawnSync('bash', [fake, '--wait', dir], { cwd: tmp, encoding: 'utf8' });
    assert.equal(w.status, want, `${name}: ${w.stdout}`);
    assert.match(w.stdout, name === 'ok' ? /built va/ : /broke/, 'its log is shown');
  }
  // Still running at its limit: stopped (with everything it started), never waited on longer.
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'other-groups.sh'), 'utf8');
  const marker = path.join(tmp, 'child-alive');
  fs.writeFileSync(fake, src.replace(/\nfailed=""[\s\S]*$/, `\necho working; (while true; do touch ${marker}; sleep 1; done) & wait\n`));
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'src', 'groups.mjs'), 'console.log("md")\n'); // no other group to put back here
  const hang = path.join(tmp, 'hang');
  spawnSync('bash', [fake, '--start', hang], { cwd: tmp });
  const t1 = Date.now();
  const h = spawnSync('bash', [fake, '--wait', hang], { cwd: tmp, encoding: 'utf8', env: { ...process.env, OTHER_GROUPS_LIMIT: '2' } });
  assert.equal(h.status, 1);
  assert.match(h.stdout, /did not finish in/);
  assert.match(h.stdout, /working/, 'its log is shown');
  assert.ok(Date.now() - t1 < 15_000, 'gives up at its limit');
  fs.rmSync(marker, { force: true });
  spawnSync('sleep', ['2']);
  assert.ok(!fs.existsSync(marker), 'everything it started is stopped');
  const none = spawnSync('bash', [fake, '--wait', path.join(tmp, 'never')], { cwd: tmp, encoding: 'utf8' });
  assert.equal(none.status, 1, 'not started: fails at once, never hangs');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('checks.yml runs the tests on code pushes to main and ignores exactly the data paths', () => {
  const w = YAML.parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'checks.yml'), 'utf8'));
  assert.equal(w.name, 'Checks');
  assert.deepEqual(w.on.push.branches, ['main']);
  assert.deepEqual(w.on.push['paths-ignore'], DATA_PATHS.map(p => p.includes('.') ? p : `${p}/**`));
  assert.ok(!('pull_request_target' in w.on));
  assert.deepEqual(w.permissions, { contents: 'read' });
  assert.equal(w.concurrency, undefined, 'never in the update\u2019s queue');
  const runs = w.jobs.test.steps.map(s => s.run || '').join('\n');
  assert.match(runs, /npm test/);
  assert.match(runs, /python3 -m unittest discover -s forecast -p 'test_\*\.py'/);
  assert.doesNotMatch(JSON.stringify(w), /secrets\.|deploy-pages|git push/);
});

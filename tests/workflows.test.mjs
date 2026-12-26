// The two workflows, ready for a group going public (inactive while only
// Maryland is public): valid YAML; Maryland's steps as they were; every
// other public group run on its own, so one group's failure stops neither
// the next group nor Maryland's save and publish; each group's own forecast
// folder, check and kept live forecast; generated Virginia files never in git.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { listGroups, loadGroup, outPaths } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wf = f => YAML.parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8'));
const step = (steps, name) => steps.find(s => s.name === name);

test('the update job: Maryland first and unchanged, every other public group on its own, built at the same time', () => {
  const steps = wf('bay-report.yml').jobs.report.steps;
  const runs = steps.map(s => s.run || '').join('\n');
  // Maryland's own commands, as before.
  for (const c of ['node src/run.mjs\n', 'python3 forecast/build.py --out site/map/fc --run', 'python3 forecast/keep_live.py site/map/fc', 'node src/buoys.mjs --out site/map/fc', 'python3 forecast/check.py site/map/fc'])
    assert.ok(runs.includes(c) || runs.includes(c.trim()), c);
  // Started in the background after Maryland's update, before Maryland's
  // forecast; waited for before the save (owners, 18 Dec 2026).
  const start = step(steps, 'Start the other public groups');
  assert.equal(start.if, "steps.run.outputs.ran == 'true'");
  assert.equal(start.run, 'bash tools/other-groups.sh --start "$RUNNER_TEMP/other-groups"');
  assert.equal(start.env.RUN_ID, '${{ steps.run.outputs.run_id }}', 'Maryland\u2019s update id');
  const others = step(steps, 'The other public groups');
  assert.ok(others, 'the other groups\u2019 step');
  assert.equal(others['continue-on-error'], true, 'a group\u2019s failure never fails the job');
  assert.equal(others.run, 'bash tools/other-groups.sh --wait "$RUNNER_TEMP/other-groups"');
  const at = i => steps.findIndex(i);
  assert.ok(at(s => s.id === 'run') < steps.indexOf(start), 'after Maryland\u2019s update');
  assert.ok(at(s => /pip install/.test(s.run || '')) < steps.indexOf(start), 'after the forecast packages are installed');
  assert.ok(steps.indexOf(start) < at(s => s.id === 'forecast'), 'before Maryland\u2019s forecast, so they run together');
  assert.ok(steps.indexOf(others) < at(s => s.name === 'Save it in the archive'), 'finished before the save');
  // The groups' loop, unchanged, now in tools/other-groups.sh.
  const r = fs.readFileSync(path.join(ROOT, 'tools', 'other-groups.sh'), 'utf8');
  assert.match(r, /for g in \$\(node src\/groups\.mjs --public\)/);
  assert.match(r, /\[ "\$g" = "md" \] && continue/);
  // Each group in its own subshell, its failure recorded, the loop going on.
  assert.match(r, /if ! \(\n[\s\S]*\); then failed="\$failed \$g"; fi/);
  // Maryland's update id, so every group is the same update (17 Dec 2026 review).
  assert.match(r, /GITHUB_OUTPUT= node src\/run\.mjs --group "\$g" --run "\$RUN_ID" \|\| exit 1/);
  assert.match(r, /python3 forecast\/build\.py --group "\$g" --out "\$fc" --run "\$RUN_ID"/);
  assert.match(r, /python3 forecast\/check\.py "\$fc" --group "\$g"/);
  assert.match(r, /python3 forecast\/keep_live\.py "\$fc" --group "\$g"/);
  assert.match(r, /node src\/buoys\.mjs --group "\$g" --out "\$fc"/);
  // Run at the same time as Maryland's check, so each check has its own temporary file.
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'forecast', 'check.py'), 'utf8'), /'\/tmp\/check-nwps\.grib2'/);
});

test('the update job skips the tests only when main\u2019s code passed them, and otherwise runs them first', () => {
  const w = wf('bay-report.yml');
  assert.equal(w.permissions.actions, 'read', 'to read the checks');
  const steps = w.jobs.report.steps;
  const code = steps.find(s => s.id === 'code');
  assert.equal(code.run, 'node src/code-check.mjs');
  assert.equal(code.if, "steps.due.outputs.due == 'true'");
  assert.equal(code.env.GITHUB_TOKEN, '${{ github.token }}');
  assert.ok(steps.indexOf(code) < steps.findIndex(s => /npm ci/.test(s.run || '')), 'before the packages, which follow the chosen code');
  const tests = steps.filter(s => /npm test|unittest/.test(s.run || ''));
  assert.equal(tests.length, 2);
  for (const t of tests) assert.match(t.if, /steps\.code\.outputs\.mode == 'untested'/, `${t.name} only without checked code`);
  // The tests never stand between a checked update and the save.
  assert.ok(!steps.some(s => /npm test|unittest/.test(s.run || '') && !/untested/.test(s.if || '')));
});

test('the publish job rebuilds every public group\u2019s ratings and keeps each one\u2019s live forecast', () => {
  const steps = wf('pages.yml').jobs.publish.steps;
  assert.ok(steps.some(s => s.run === 'node src/run.mjs --rebuild-map'), 'Maryland\u2019s, as before');
  const r = step(steps, "The other public groups' ratings");
  assert.equal(r['continue-on-error'], true);
  assert.match(r.run, /node src\/run\.mjs --group "\$g" --rebuild-map \|\| failed=/);
  const f = step(steps, "The other public groups' forecasts and buoys");
  assert.equal(f['continue-on-error'], true);
  assert.match(f.run, /keep_live\.py "\$fc" --group "\$g"/);
  assert.ok(steps.indexOf(f) < steps.findIndex(s => s.uses?.startsWith('actions/upload-pages-artifact')));
});

test('the workflows\u2019 helper names each group\u2019s forecast folder', () => {
  const p = (g, f) => execFileSync(process.execPath, [path.join(ROOT, 'src', 'groups.mjs'), '--path', g, f], { encoding: 'utf8' }).trim();
  assert.equal(p('md', 'forecast'), 'site/map/fc');
  assert.equal(p('va', 'forecast'), 'site/map/fc-va');
});

test('a group\u2019s generated files under site/ are never committed', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map(l => l.trim());
  for (const g of listGroups(ROOT)) {
    if (g.id === 'md') continue;
    // As if public: its forecast, ratings and rules are built at each update, like Maryland's.
    const o = outPaths(ROOT, { ...loadGroup(ROOT, g.id).group, public: true });
    for (const k of ['forecast', 'ratings', 'rules']) {
      const rel = path.relative(ROOT, o[k]).split(path.sep).join('/') + '/';
      assert.ok(ignore.some(l => l && rel.startsWith(l.replace(/^\//, ''))), `${rel} is in .gitignore`);
    }
  }
  assert.ok(ignore.includes('preview/'));
});

// The First 1,000 counter (owners, 18 Dec 2026): a step in each update,
// before the save, and an hourly job that only counts. The store's keys are
// secrets given only to the counting step; nothing runs on pull requests.
const SPOT_SECRETS = ['SHOPIFY_STORE', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'SHOPIFY_ADMIN_TOKEN'];
const secretsOnlyInEnv = (steps, counter) => {
  for (const s of steps) {
    const text = JSON.stringify({ ...s, env: undefined });
    assert.doesNotMatch(text, /secrets\./, `no secret outside a step's env (${s.name || s.uses || s.run})`);
    if (s !== counter) assert.ok(!Object.values(s.env || {}).some(v => /secrets\./.test(v)), `${s.name || s.uses} has no secret`);
  }
  for (const k of SPOT_SECRETS) assert.equal(counter.env[k], `\${{ secrets.${k} }}`);
};

test('the update job counts the open spots before the save, and saves them', () => {
  const steps = wf('bay-report.yml').jobs.report.steps;
  const s = step(steps, 'Count the open spots in The First 1,000');
  assert.ok(s, 'the counting step');
  assert.equal(s.id, 'spots');
  assert.equal(s.if, "steps.run.outputs.ran == 'true'");
  assert.equal(s['continue-on-error'], true, 'a failed count never stops the update');
  assert.equal(s.run, 'node src/spots.mjs --always');
  const at = steps.indexOf(s);
  assert.ok(at > steps.findIndex(x => x.name === 'The other public groups'), 'after the other groups');
  const save = steps.findIndex(x => x.name === 'Save it in the archive');
  assert.ok(at < save, 'before the save');
  const r = steps[save].run;
  assert.match(r, /git add archive site\/data season spots\n/);
  assert.match(r, /if \[ -f site\/map\/spots\.json \]; then git add site\/map\/spots\.json; fi/);
  assert.match(r, /git pull --rebase origin main\n\s*git push/);
  // The hourly count may have saved while the update ran: its files are kept,
  // before the add, so the save never clashes with it (review, 18 Dec 2026).
  assert.match(r, /git fetch origin main\n\s*if ! git diff --quiet HEAD origin\/main -- spots site\/map\/spots\.json; then\n[^\n]*\n\s*git checkout origin\/main -- spots\n\s*git checkout origin\/main -- site\/map\/spots\.json 2>\/dev\/null \|\| true\n\s*fi\n/);
  assert.ok(r.indexOf('git fetch origin main') < r.indexOf('git add archive'), 'kept before the add');
  secretsOnlyInEnv(steps, s);
  assert.ok(steps.findIndex(x => x.uses?.startsWith('actions/upload-pages-artifact')) > save, 'published after');
});

test('the hourly job only counts, saves and asks for a publish', () => {
  const w = wf('spots.yml');
  assert.equal(w.name, 'The First 1,000 spots');
  assert.equal(w.on.schedule, undefined, 'the hourly run is off while the online number is set by hand (Corey, 18 Dec 2026)');
  assert.deepEqual(w.on.push, { branches: ['main'], paths: ['config/spots.json'] });
  assert.ok('workflow_dispatch' in w.on);
  assert.ok(!('pull_request' in w.on) && !('pull_request_target' in w.on), 'never on pull requests');
  assert.deepEqual(w.permissions, { contents: 'write', actions: 'write' });
  assert.equal(w.concurrency.group, 'spots', 'not the update\u2019s group: it never cancels a waiting update');
  const steps = w.jobs.count.steps;
  assert.equal(steps[0].uses, 'actions/checkout@v4');
  assert.equal(steps[0].with.ref, 'main');
  const count = step(steps, 'Count the open spots in The First 1,000');
  assert.equal(count.run, 'node src/spots.mjs');
  assert.ok(!count['continue-on-error'], 'a failed read fails the run visibly');
  assert.ok(!steps.some(x => /npm (ci|install)/.test(x.run || '')), 'no packages needed');
  const save = step(steps, 'Save the count');
  assert.equal(save.if, "steps.count.outputs.changed == 'true'");
  assert.match(save.run, /git add spots\n/);
  assert.match(save.run, /git commit -m "The First 1,000: spots open updated"\n\s*git pull --rebase origin main\n\s*git push/);
  const pub = step(steps, 'Publish the page');
  assert.equal(pub.if, "steps.count.outputs.publish == 'true'");
  assert.equal(pub.env.GH_TOKEN, '${{ github.token }}');
  assert.match(pub.run, /gh run list --workflow bay-report\.yml --status "\$s"/);
  // Only a waiting Bay report run holds the publish back (a new page run
  // would replace it in the shared queue); a running one does not.
  assert.match(pub.run, /for s in queued pending waiting requested; do/);
  assert.doesNotMatch(pub.run, /in_progress/);
  assert.match(pub.run, /gh workflow run pages\.yml --ref main -f from=spots/);
  secretsOnlyInEnv(steps, count);
});

test('no publish goes out with a forecast that is not whole, whoever started it', () => {
  const w = wf('pages.yml');
  assert.equal(w.on.workflow_dispatch.inputs.from.default, '');
  assert.equal(w.permissions.actions, 'read', 'it may read the Bay report run\u2019s upload');
  const steps = w.jobs.publish.steps;
  // First choice: the latest Bay report run's own upload, checked whole.
  const rep = step(steps, 'The forecast from the latest Bay report update');
  assert.equal(rep.id, 'from_report');
  assert.match(rep.run, /bash tools\/forecast-from-report\.sh \$dirs/);
  assert.match(rep.env.GH_TOKEN, /github\.token/);
  const sh = fs.readFileSync(path.join(ROOT, 'tools/forecast-from-report.sh'), 'utf8');
  assert.match(sh, /actions\/workflows\/bay-report\.yml\/runs\?status=success/);
  assert.match(sh, /gh run download "\$run" -R "\$REPO" -n github-pages/);
  assert.match(sh, /python3 forecast\/whole\.py "\$rep\/\$fc"/);
  assert.match(sh, /\[ "\$r" = "\$\{GITHUB_RUN_ID:-\}" \] && continue/, 'never its own run');
  // The live page is copied only when that fails, for Maryland and each group.
  const keep = step(steps, 'Keep the live forecast');
  assert.equal(keep.id, 'keep');
  assert.equal(keep.if, undefined);
  assert.match(keep.run, /python3 forecast\/whole\.py site\/map\/fc \|\| \{ rm -rf site\/map\/fc && python3 forecast\/keep_live\.py site\/map\/fc; \}/);
  const groups = step(steps, "The other public groups' forecasts and buoys");
  assert.equal(groups.id, 'keep_groups');
  assert.match(groups.run, /if ! python3 forecast\/whole\.py "\$fc"; then/);
  // Then the check, for every trigger, before anything is uploaded.
  const stop = step(steps, 'Stop if the forecast is not whole');
  assert.equal(stop.if, undefined, 'it runs for every publish');
  assert.match(stop.run, /python3 forecast\/whole\.py \$dirs/);
  assert.match(stop.run, /exit 1/);
  assert.equal(stop['continue-on-error'], undefined, 'it must stop the publish');
  assert.ok(steps.indexOf(rep) < steps.indexOf(keep) && steps.indexOf(groups) < steps.indexOf(stop));
  assert.ok(steps.indexOf(stop) < steps.findIndex(s => s.uses?.startsWith('actions/upload-pages-artifact')));
  // The Bay report keeps its upload long enough for that, and never
  // publishes a forecast that is not whole either: it puts back the last
  // update's, or saves the update without publishing it.
  const bsteps = wf('bay-report.yml').jobs.report.steps;
  const up = bsteps.find(s => s.uses?.startsWith('actions/upload-pages-artifact'));
  assert.ok(up.with['retention-days'] >= 2);
  const only = step(bsteps, 'Publish only a whole forecast');
  assert.equal(only['continue-on-error'], undefined, 'it must stop the publish');
  assert.match(only.run, /bash tools\/forecast-from-report\.sh \$bad/);
  assert.match(only.run, /exit 1/);
  assert.ok(bsteps.indexOf(step(bsteps, 'Save it in the archive')) < bsteps.indexOf(only), 'the update is saved first');
  assert.ok(bsteps.indexOf(only) < bsteps.indexOf(up));
});

test('the open spots file is published, not ignored', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  for (const f of ['site/map/spots.json', 'spots/state.json', 'spots/log.md', 'config/spots.json'])
    assert.ok(!ignore.some(l => f.startsWith(l.replace(/^\//, '')) || f === l), `${f} is not in .gitignore`);
  // git itself agrees (exit 1: none of them is ignored).
  const r = spawnSync('git', ['check-ignore', 'site/map/spots.json', 'spots/state.json', 'spots/log.md'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
});

// The light refresh (owners, 18 Dec 2026): the update, the code publish and
// the light refresh share one queue that keeps every waiting run; each
// publish keeps its upload for 3 days, for the light refresh to download.
test('the update, the code publish and the light refresh share one queue that never drops a waiting run', () => {
  for (const f of ['bay-report.yml', 'pages.yml', 'light.yml']) {
    const w = wf(f);
    assert.deepEqual(w.concurrency, { group: 'bay-report', 'cancel-in-progress': false, queue: 'max' }, f);
    const steps = Object.values(w.jobs)[0].steps;
    const up = steps.filter(s => s.uses?.startsWith('actions/upload-pages-artifact'));
    assert.equal(up.length, 1, f);
    assert.equal(up[0].with['retention-days'], 3, `${f} keeps its upload 3 days`);
  }
});

// A start that waited in the queue behind a running update (the owners'
// 4:38 am start on 21, 23, 24, 25 and 26 Dec 2026) must find that update
// saved: from the commit that started it, it built the same update again
// and its save clashed with the other one's.
test('the update reads main as it is when it starts, so a start that waited behind a running update changes nothing', () => {
  const steps = wf('bay-report.yml').jobs.report.steps;
  const co = steps.filter(s => s.uses?.startsWith('actions/checkout'));
  assert.equal(co.length, 1);
  assert.equal(co[0].with?.ref, 'main');
  assert.equal(steps.indexOf(co[0]), 0, 'before anything reads the archive');
  assert.equal(steps.findIndex(s => s.id === 'due') > 0, true);
  assert.equal(steps.find(s => s.id === 'due').run, 'node src/runs.mjs --due');
});

test('each workflow\u2019s top comment says what updates when', () => {
  const line1 = 'Ratings, report and forecast: 4:30 am, 12:30 pm and 7:45 pm';
  const line2 = 'Measured readings and Weather Service warnings: every hour from 5:30 am';
  for (const f of ['bay-report.yml', 'pages.yml', 'light.yml']) {
    const head = fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8').split('\nname:')[0].replace(/\n#\s*/g, ' ');
    assert.ok(head.includes(line1), `${f}: ${line1}`);
    assert.ok(head.includes(line2), `${f}: ${line2}`);
  }
});

test('the update saves the finished days\u2019 light refreshes before its save, and never fails for them', () => {
  const steps = wf('bay-report.yml').jobs.report.steps;
  const s = step(steps, 'Save the light refreshes of finished days');
  assert.ok(s);
  assert.equal(s.run, 'node src/light-day.mjs --archive');
  assert.equal(s.if, "steps.run.outputs.ran == 'true'");
  assert.equal(s['continue-on-error'], true);
  assert.equal(s.env.GITHUB_TOKEN, '${{ github.token }}');
  const save = steps.findIndex(x => x.name === 'Save it in the archive');
  assert.equal(steps.indexOf(s), save - 1, 'just before the save');
  assert.match(steps[save].run, /git add archive /, 'which saves archive/YYYY/MM/DD/light.json.gz with the update');
});

test('a code publish carries the light refresh forward before its upload, and never fails for it', () => {
  const steps = wf('pages.yml').jobs.publish.steps;
  const s = step(steps, 'Carry the light refresh forward');
  assert.ok(s);
  assert.equal(s.run, 'node src/light-site.mjs --carry site');
  assert.equal(s['continue-on-error'], true);
  assert.ok(steps.indexOf(s) < steps.findIndex(x => x.uses?.startsWith('actions/upload-pages-artifact')));
  assert.ok(steps.indexOf(s) > steps.findIndex(x => x.name === "Stop the count's publish if the forecast was not kept whole"));
});

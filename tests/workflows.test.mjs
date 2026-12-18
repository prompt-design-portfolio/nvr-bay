// The two workflows, ready for a group going public (inactive while only
// Maryland is public): valid YAML; Maryland's steps as they were; every
// other public group run on its own, so one group's failure stops neither
// the next group nor Maryland's save and publish; each group's own forecast
// folder, check and kept live forecast; generated Virginia files never in git.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { listGroups, loadGroup, outPaths } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wf = f => YAML.parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8'));
const step = (steps, name) => steps.find(s => s.name === name);

test('the update job: Maryland first and unchanged, then each other public group on its own', () => {
  const steps = wf('bay-report.yml').jobs.report.steps;
  const runs = steps.map(s => s.run || '').join('\n');
  // Maryland's own commands, as before.
  for (const c of ['node src/run.mjs\n', 'python3 forecast/build.py --out site/map/fc --run', 'python3 forecast/keep_live.py site/map/fc', 'node src/buoys.mjs --out site/map/fc', 'python3 forecast/check.py site/map/fc'])
    assert.ok(runs.includes(c) || runs.includes(c.trim()), c);
  const others = step(steps, 'The other public groups');
  assert.ok(others, 'the other groups\u2019 step');
  assert.equal(others['continue-on-error'], true, 'a group\u2019s failure never fails the job');
  const at = steps.indexOf(others);
  assert.ok(at > steps.findIndex(s => s.id === 'run') && at < steps.findIndex(s => s.name === 'Save it in the archive'), 'after Maryland\u2019s update, before the save');
  const r = others.run;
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
  assert.equal(others.env.RUN_ID, '${{ steps.run.outputs.run_id }}');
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

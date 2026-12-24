// Runs the seafloor relief build's Python tests (tools/relief/tests/test_*.py,
// one file per part; tools/relief/README.md, Contracts, tests) when the build's
// Python is here: RELIEF_PYTHON if set, else .venv-relief/bin/python at the top
// of the repository. Without it each file is skipped with a note (CI has no
// venv). A test that needs BlueTopo, Blender or the Stage 1 outputs skips
// itself unless RELIEF_CACHE, bpy or RELIEF_STAGE1 is there; RELIEF_SLOW=1
// adds the slow ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIR = path.join(ROOT, 'tools', 'relief', 'tests');
// The same as DETERMINISTIC_ENV in tools/relief/contract.py (relief-contract.test.mjs checks).
const DETERMINISTIC_ENV = {
  PYTHONHASHSEED: '0',
  OMP_NUM_THREADS: '1',
  OPENBLAS_NUM_THREADS: '1',
  MKL_NUM_THREADS: '1',
  GDAL_NUM_THREADS: '1',
  GDAL_CACHEMAX: '512',
  LC_ALL: 'C',
  TZ: 'UTC',
};
const python = process.env.RELIEF_PYTHON || path.join(ROOT, '.venv-relief', 'bin', 'python');
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^test_[a-z0-9_]+\.py$/.test(f)).sort() : [];
const LIMIT_MS = 10 * 60e3;

test('there is a Python test file for the contracts', () => assert.ok(files.includes('test_contract.py')));

for (const f of files) {
  test(`relief Python tests: ${f}`, { timeout: LIMIT_MS + 30e3 }, t => {
    if (!fs.existsSync(python)) return t.skip(`no relief Python at ${path.relative(ROOT, python) || python}: set RELIEF_PYTHON or make .venv-relief (tools/relief/README.md)`);
    const r = spawnSync(python, ['-I', '-m', 'unittest', 'discover', '-s', 'tools/relief/tests', '-t', 'tools/relief', '-p', f],
      { cwd: ROOT, env: { ...process.env, ...DETERMINISTIC_ENV }, encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 64 * 2 ** 20 });
    if (r.error) throw r.error;
    assert.equal(r.status, 0, `${f} failed:\n${`${r.stdout}\n${r.stderr}`.slice(-8000)}`);
    const ran = (r.stderr.match(/Ran (\d+) tests?/) || [])[1];
    t.diagnostic(`${ran ?? '?'} tests${/skipped=(\d+)/.test(r.stderr) ? `, ${r.stderr.match(/skipped=(\d+)/)[1]} skipped` : ''}`);
  });
}

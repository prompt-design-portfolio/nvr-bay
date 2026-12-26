// Runs the seafloor relief build's Python tests (tools/relief/tests/test_*.py,
// one file per part; tools/relief/README.md, Contracts, tests) when the build's
// Python is here: RELIEF_PYTHON if set, else .venv-relief/bin/python at the top
// of the repository. Without it (CI has no venv), the files that need only the
// standard library (STDLIB_FILES) run with the system python3 -I -S, which
// leaves every installed package out, so their numpy, Pillow and pmtiles parts
// skip themselves; the other files are skipped with a note. A test that needs
// BlueTopo, Blender or the Stage 1 outputs skips itself unless RELIEF_CACHE,
// bpy or RELIEF_STAGE1 is there; RELIEF_SLOW=1 adds the slow ones.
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
// Each imports only the standard library and contract.py, inputs.py,
// licence.py or build-relief.py (which import only the standard library at
// the top), and skips its tests that need more when it is not there.
const STDLIB_FILES = ['test_build_relief.py', 'test_contract.py', 'test_inputs.py'];
const venv = process.env.RELIEF_PYTHON || path.join(ROOT, '.venv-relief', 'bin', 'python');
const haveVenv = fs.existsSync(venv);
// The system python3 on the PATH, if there is one.
const system = haveVenv ? null : (() => {
  const r = spawnSync('python3', ['-I', '-S', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
})();
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^test_[a-z0-9_]+\.py$/.test(f)).sort() : [];
const LIMIT_MS = 10 * 60e3;

test('there is a Python test file for the contracts', () => assert.ok(files.includes('test_contract.py')));
test('every file the system Python runs is there', () => { for (const f of STDLIB_FILES) assert.ok(files.includes(f), f); });

for (const f of files) {
  test(`relief Python tests: ${f}`, { timeout: LIMIT_MS + 30e3 }, t => {
    const where = venv.startsWith(ROOT + path.sep) ? path.relative(ROOT, venv) : venv;
    const noVenv = `no relief Python at ${where}: set RELIEF_PYTHON or make .venv-relief (tools/relief/README.md)`;
    let python = venv, args = ['-I'];
    if (!haveVenv) {
      if (!STDLIB_FILES.includes(f)) return t.skip(noVenv);
      if (!system) return t.skip(`${noVenv}; no python3 for the standard-library tests either`);
      python = system; args = ['-I', '-S'];
      t.diagnostic(`no relief Python at ${where}: the standard-library tests only, with ${system} -I -S`);
    }
    const r = spawnSync(python, [...args, '-m', 'unittest', 'discover', '-s', 'tools/relief/tests', '-t', 'tools/relief', '-p', f],
      { cwd: ROOT, env: { ...process.env, ...DETERMINISTIC_ENV }, encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 64 * 2 ** 20 });
    if (r.error) throw r.error;
    assert.equal(r.status, 0, `${f} failed:\n${`${r.stdout}\n${r.stderr}`.slice(-8000)}`);
    const ran = (r.stderr.match(/Ran (\d+) tests?/) || [])[1];
    t.diagnostic(`${ran ?? '?'} tests${/skipped=(\d+)/.test(r.stderr) ? `, ${r.stderr.match(/skipped=(\d+)/)[1]} skipped` : ''}`);
  });
}

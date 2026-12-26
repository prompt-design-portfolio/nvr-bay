#!/usr/bin/env node
// Makes expected.json for tests/golden-md.test.mjs: the hashes of Maryland's
// output on the code as it was before Virginia (17 Dec 2026). Run it again
// only when the owners approve a change to Maryland's output, and say which.
//
//   node tests/fixtures/golden-md/make.mjs
import fs from 'node:fs';
import path from 'node:path';
import { HERE, FALLBACK_CALENDAR, ROOT, computeAll } from './golden.mjs';
import { calendarOf } from '../../../src/run.mjs';

// The calendar the 14 Dec report is rebuilt with (golden.mjs explains).
if (!fs.existsSync(FALLBACK_CALENDAR)) fs.writeFileSync(FALLBACK_CALENDAR, JSON.stringify(calendarOf({}, ROOT), null, 1) + '\n');
const all = computeAll();
// The caption is hashed as rebuilt from before 26 Dec 2026 (golden.mjs,
// captionBefore); `once` and `d8b` are checked by the test, not pinned here.
delete all.once;
delete all.d8b;
const out = {
  _about: 'Hashes of Maryland\u2019s output rebuilt from seven archived updates (golden.mjs). Made by make.mjs on the code before Virginia, 17 Dec 2026. d8 is what the Potomac striped bass line and link said then; the test checks them against EXPECTED_D8.',
  ...all,
};
fs.writeFileSync(path.join(HERE, 'expected.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`expected.json: ${Object.keys(all.runs).length} updates, ${Object.values(all.runs).reduce((n, p) => n + Object.keys(p).length, 0)} parts, ${all.d8_count} Potomac season entries (${all.d8.length} distinct).`);

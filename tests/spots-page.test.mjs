// The open-spots line on the Hot Map (Corey, 18 Dec 2026): the page shows a
// number only from a spots.json that is present, well formed and no more
// than 24 hours old; anything else shows the offer with no number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSpots, spotsLine, loadSpots, SPOTS_MAX_AGE } from '../site/map/spots.js';

const NOW = Date.parse('2026-12-18T15:00:00-05:00');
const ok = { open: 796, updated: '2026-12-18T14:07:00-05:00' };

test('a good file gives its number', () => {
  assert.deepEqual(readSpots(ok, NOW), ok);
  assert.deepEqual(readSpots({ open: 0, updated: '2026-12-18T14:07:00-05:00' }, NOW), { open: 0, updated: '2026-12-18T14:07:00-05:00' });
  // exactly 24 hours old still counts; a UTC time is read as well
  assert.ok(readSpots({ open: 5, updated: new Date(NOW - SPOTS_MAX_AGE).toISOString() }, NOW));
});

test('missing: no file, no number', () => {
  assert.equal(readSpots(null, NOW), null);
  assert.equal(readSpots(undefined, NOW), null);
});

test('stale: older than 24 hours gives no number', () => {
  assert.equal(readSpots({ open: 796, updated: new Date(NOW - SPOTS_MAX_AGE - 60e3).toISOString() }, NOW), null);
  assert.equal(readSpots({ open: 796, updated: '2026-12-16T14:07:00-05:00' }, NOW), null);
});

test('from the future (a wrong clock) gives no number', () => {
  assert.equal(readSpots({ open: 796, updated: '2026-12-18T16:00:00-05:00' }, NOW), null);
  // a few minutes ahead is allowed for clock drift
  assert.ok(readSpots({ open: 796, updated: '2026-12-18T15:05:00-05:00' }, NOW));
});

test('malformed files give no number', () => {
  for (const bad of ['796', 796, [], [796], {}, { open: '796', updated: ok.updated }, { open: -1, updated: ok.updated },
    { open: 795.5, updated: ok.updated }, { open: NaN, updated: ok.updated }, { open: 100001, updated: ok.updated }, { open: null, updated: ok.updated },
    { open: 796 }, { open: 796, updated: 'yesterday' }, { open: 796, updated: '2026-13-45T99:00:00Z' }, { open: 796, updated: 1766087220000 }]) {
    assert.equal(readSpots(bad, NOW), null, JSON.stringify(bad));
  }
});

test('the two lines', () => {
  assert.equal(spotsLine({ open: 796 }), '796 of The First 1,000 spots open');
  assert.equal(spotsLine({ open: 1 }), '1 of The First 1,000 spots open');
  assert.equal(spotsLine({ open: 1000 }), '1,000 of The First 1,000 spots open');
  assert.equal(spotsLine({ open: 0 }), 'The First 1,000 is full. Join the list for the drop.');
});

test('loading: any failure is no number, never an error', async () => {
  const res = (status, body) => async (url, opts) => {
    assert.equal(url, './spots.json'); assert.equal(opts.cache, 'no-cache');
    return { ok: status === 200, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) };
  };
  assert.deepEqual(await loadSpots(res(200, ok), () => NOW), ok);
  assert.equal(await loadSpots(res(404, ''), () => NOW), null);
  assert.equal(await loadSpots(res(200, '{"open": 7'), () => NOW), null);
  assert.equal(await loadSpots(res(200, { open: 796, updated: '2026-12-10T00:00:00Z' }), () => NOW), null);
  assert.equal(await loadSpots(async () => { throw new Error('offline'); }, () => NOW), null);
});

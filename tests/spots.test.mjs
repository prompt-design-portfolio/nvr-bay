// The First 1,000 counter (owners, 18 Dec 2026): the arithmetic, the rule
// that an unsubscribe never hands a spot back, the rises that are allowed and
// logged, the store reading (with a stand-in store: no test ever reaches the
// network), writing nothing on any failure, and a log with counts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nextSpots, checkConfig, classify, storeHost, readCounts, main, SEARCH, MAX_PAGES } from '../src/spots.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-19T15:07:00Z');
const LATER = new Date('2026-12-19T16:07:00Z');
const CONFIG = { total: 1000, manual: 200 };
const c = (online, tests = 0, manualTagged = 0) => ({ online, tests, manualTagged });

test('the arithmetic with 200 manual sign-ups and no earlier run', () => {
  for (const [online, open] of [[0, 800], [6, 794], [4, 796], [800, 0], [900, 0]]) {
    const r = nextSpots({ config: CONFIG, counts: c(online), prev: null, now: NOW });
    assert.equal(r.spots.open, open, `${online} online`);
    assert.equal(r.state.held, 0);
    assert.equal(r.rose, false);
  }
});

test('the page\u2019s file holds only open and the time, in Maryland time', () => {
  const r = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  assert.deepEqual(Object.keys(r.spots), ['open', 'updated']);
  assert.equal(r.spots.updated, '2026-12-19T10:07:00-05:00');
  assert.match(r.logLines[0], /first count: open 796/);
});

test('an unsubscribe holds the number where it was, and later sign-ups still take spots', () => {
  const a = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  const b = nextSpots({ config: CONFIG, counts: c(3), prev: a.state, now: LATER });
  assert.equal(b.spots.open, 796);
  assert.equal(b.state.held, 1);
  assert.equal(b.rose, false);
  assert.equal(b.logLines.length, 1);
  assert.match(b.logLines[0], /1 online sign-up left the list \(unsubscribed or deleted\)/);
  const d = nextSpots({ config: CONFIG, counts: c(5), prev: b.state, now: LATER });
  assert.equal(d.spots.open, 794, 'two new sign-ups take two spots');
  assert.equal(d.state.held, 1, 'a rise in sign-ups never lowers what is held');
  assert.match(d.logLines[0], /open 796 → 794\./);
});

test('a change of the owners\u2019 numbers moves it either way and is logged', () => {
  const a = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  const up = nextSpots({ config: { total: 1000, manual: 195 }, counts: c(4), prev: a.state, now: LATER });
  assert.equal(up.spots.open, 801);
  assert.equal(up.rose, true);
  assert.match(up.logLines.join('\n'), /open 796 → 801\. The manual number changed from 200 to 195\./);
  const down = nextSpots({ config: { total: 1000, manual: 210 }, counts: c(4), prev: a.state, now: LATER });
  assert.equal(down.spots.open, 786);
  assert.match(down.logLines.join('\n'), /The manual number changed from 200 to 210/);
});

test('a sign-up newly tagged "test" hands its spot back, and it is logged', () => {
  const a = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  const b = nextSpots({ config: CONFIG, counts: c(3, 1), prev: a.state, now: LATER });
  assert.equal(b.spots.open, 797);
  assert.equal(b.rose, true);
  assert.equal(b.state.held, 0);
  assert.match(b.logLines.join('\n'), /open 796 → 797\. 1 sign-up was tagged "test"/);
});

test('a sign-up newly tagged "manual" (already in the manual number) is not counted twice', () => {
  const a = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  const b = nextSpots({ config: CONFIG, counts: c(3, 0, 1), prev: a.state, now: LATER });
  assert.equal(b.spots.open, 797);
  assert.equal(b.rose, true);
  assert.match(b.logLines.join('\n'), /tagged "manual"/);
});

test('a "test" tag explains only as many drops as there were; the rest are held', () => {
  const a = nextSpots({ config: CONFIG, counts: c(10), prev: null, now: NOW });
  const b = nextSpots({ config: CONFIG, counts: c(7, 1), prev: a.state, now: LATER });
  assert.equal(b.state.held, 2);
  assert.equal(b.spots.open, 791, 'up by one (the test), not three');
  // A new test sign-up with no drop in the online count changes nothing.
  const d = nextSpots({ config: CONFIG, counts: c(7, 2), prev: b.state, now: LATER });
  assert.equal(d.spots.open, 791);
  assert.equal(d.rose, false);
  assert.deepEqual(d.logLines, []);
});

test('never below 0, and full stays full when people leave', () => {
  const a = nextSpots({ config: CONFIG, counts: c(900), prev: null, now: NOW });
  assert.equal(a.spots.open, 0);
  const b = nextSpots({ config: CONFIG, counts: c(850), prev: a.state, now: LATER });
  assert.equal(b.spots.open, 0);
  assert.equal(b.rose, false);
  const d = nextSpots({ config: { total: 1000, manual: 1000 }, counts: c(0), prev: null, now: NOW });
  assert.equal(d.spots.open, 0);
});

test('no change, no log line', () => {
  const a = nextSpots({ config: CONFIG, counts: c(4), prev: null, now: NOW });
  const b = nextSpots({ config: CONFIG, counts: c(4), prev: a.state, now: LATER });
  assert.deepEqual(b.logLines, []);
  assert.equal(b.rose, false);
});

test('the owners\u2019 numbers are checked', () => {
  assert.deepEqual(checkConfig({ _about: 'x', total: 1000, manual: 200 }), { ...CONFIG, onlineByHand: null });
  for (const bad of [null, [], {}, { total: 1000 }, { total: 0, manual: 0 }, { total: 1000, manual: -1 },
    { total: 1000, manual: 1001 }, { total: 1000, manual: 200.5 }, { total: '1000', manual: 200 }, { total: 1000, manual: '200' }])
    assert.throws(() => checkConfig(bad), JSON.stringify(bad));
});

test('the committed config: 1,000 in total, 553 by hand, nothing about a person', () => {
  const text = fs.readFileSync(path.join(ROOT, 'config', 'spots.json'), 'utf8');
  const j = JSON.parse(text);
  assert.deepEqual(Object.keys(j), ['_about', 'total', 'manual', 'online_by_hand']);
  assert.equal(j.total, 1000);
  assert.equal(j.manual, 553, 'raised from 200 to 459 by Corey on 21 Dec 2026, then to 553 on 27 Dec 2026 (443 spots open): other manual sign-ups, to be added later');
  assert.equal(j.online_by_hand, 4, 'set by hand by Corey on 18 Dec 2026 until next month');
  assert.doesNotMatch(text, /@|\+?\d{3}[-. ]\d{3}[-. ]\d{4}/);
});

test('the store address is read from the secret in any usual form', () => {
  for (const s of ['nvr-test.myshopify.com', 'https://nvr-test.myshopify.com/', 'NVR-TEST.myshopify.com', 'nvr-test', ' http://nvr-test.myshopify.com '])
    assert.equal(storeHost(s), 'nvr-test.myshopify.com', s);
  for (const s of ['', undefined, 'nvrbaits.com', 'https://evil.example/nvr.myshopify.com', '-x.myshopify.com'])
    assert.throws(() => storeHost(s), String(s));
});

test('sorting: "test" first, then "manual", only "waiting list" customers, each counted once', () => {
  const nodes = [
    { id: 'gid://shopify/Customer/1', tags: ['newsletter', 'Waiting List', 'Bay map'] },
    { id: 'gid://shopify/Customer/2', tags: [' waiting list ', 'TEST'] },
    { id: 'gid://shopify/Customer/3', tags: ['waiting list', 'manual'] },
    { id: 'gid://shopify/Customer/4', tags: ['waiting list', 'manual', 'test'] },
    { id: 'gid://shopify/Customer/1', tags: ['waiting list'] },
    { id: 'gid://shopify/Customer/5', tags: ['newsletter'] },
    { id: 'gid://shopify/Customer/6', tags: ['waiting listed'] },
    { id: 'gid://shopify/Customer/7', tags: ['waiting list', 'testing'] },
  ];
  assert.deepEqual(classify(nodes), { online: 2, tests: 2, manualTagged: 1 });
});

// A stand-in store. Pages of customers; records every request.
function fakeStore({ pages, token = { access_token: 'shpat_fake_exchanged_KEY_123' }, status = 200, gqlStatus = 200, extra = {} } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    const json = body => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith('/admin/oauth/access_token')) {
      if (status !== 200) return { ok: false, status, json: async () => ({ error: 'denied for secret-shop-q7.myshopify.com' }) };
      return json(token);
    }
    if (gqlStatus !== 200) return { ok: false, status: gqlStatus, json: async () => ({ errors: 'secret-shop-q7.myshopify.com' }) };
    const after = JSON.parse(init.body).variables.after;
    const i = after ? Number(after.slice(1)) : 0;
    const p = pages[i];
    return json({ data: { customers: { nodes: p, pageInfo: { hasNextPage: i + 1 < pages.length, endCursor: i + 1 < pages.length ? `c${i + 1}` : null } } }, ...extra });
  };
  return { fetchFn, calls };
}

const ENV = { SHOPIFY_STORE: 'secret-shop-q7', SHOPIFY_CLIENT_ID: 'client-id-SECRET-9', SHOPIFY_CLIENT_SECRET: 'client-secret-SECRET-8' };
const FOUR = [[
  { id: 'gid://shopify/Customer/7001', tags: ['newsletter', 'Bay map', 'waiting list'] },
  { id: 'gid://shopify/Customer/7002', tags: ['waiting list', 'private-tag-zeta'] },
], [
  { id: 'gid://shopify/Customer/7003', tags: ['waiting list'] },
  { id: 'gid://shopify/Customer/7004', tags: ['waiting list'] },
]];

test('the store read: a key from the app, then every page, asking only for ids and tags', async () => {
  const { fetchFn, calls } = fakeStore({ pages: FOUR });
  assert.deepEqual(await readCounts(ENV, fetchFn), { online: 4, tests: 0, manualTagged: 0 });
  assert.equal(calls[0].url, 'https://secret-shop-q7.myshopify.com/admin/oauth/access_token');
  const form = new URLSearchParams(calls[0].init.body);
  assert.deepEqual([...form.keys()].sort(), ['client_id', 'client_secret', 'grant_type']);
  assert.equal(form.get('grant_type'), 'client_credentials');
  assert.equal(calls.length, 3);
  for (const g of calls.slice(1)) {
    assert.equal(g.url, 'https://secret-shop-q7.myshopify.com/admin/api/2026-10/graphql.json');
    assert.equal(g.init.headers['x-shopify-access-token'], 'shpat_fake_exchanged_KEY_123');
    const q = JSON.parse(g.init.body).query;
    assert.ok(q.includes(JSON.stringify(SEARCH)));
    assert.match(q, /nodes \{ id tags \}/);
    assert.doesNotMatch(q, /email|firstName|lastName|phone|address|displayName/i, 'nothing personal is asked for');
  }
  assert.equal(JSON.parse(calls[2].init.body).variables.after, 'c1');
});

test('a key given directly is used without asking for one', async () => {
  const { fetchFn, calls } = fakeStore({ pages: FOUR });
  await readCounts({ SHOPIFY_STORE: 'secret-shop-q7.myshopify.com', SHOPIFY_ADMIN_TOKEN: 'shpat_given' }, fetchFn);
  assert.ok(calls.every(c => c.url.endsWith('graphql.json')));
  assert.equal(calls[0].init.headers['x-shopify-access-token'], 'shpat_given');
});

test('the store read fails, never guesses, on any doubtful answer', async () => {
  const cases = {
    'key refused': fakeStore({ pages: FOUR, status: 401 }),
    'no key': fakeStore({ pages: FOUR, token: {} }),
    'read refused': fakeStore({ pages: FOUR, gqlStatus: 500 }),
    'GraphQL errors': fakeStore({ pages: FOUR, extra: { errors: [{ message: 'x' }] } }),
    'search warning': fakeStore({ pages: FOUR, extra: { extensions: { search: [{ path: ['customers'], warnings: [{ field: 'accepts_marketing', message: 'Invalid' }] }] } } }),
  };
  for (const [k, { fetchFn }] of Object.entries(cases)) await assert.rejects(readCounts(ENV, fetchFn), k);
  await assert.rejects(readCounts(ENV, async () => { throw new TypeError('fetch failed secret-shop-q7.myshopify.com'); }), /Could not reach Shopify/);
  await assert.rejects(readCounts({ ...ENV, SHOPIFY_ADMIN_TOKEN: 't' }, async () => ({ ok: true, status: 200, json: async () => ({ data: {} }) })), /no customer list/);
  await assert.rejects(readCounts({ ...ENV, SHOPIFY_CLIENT_SECRET: '' }, async () => assert.fail('no call')), /not set/);
  await assert.rejects(readCounts({ ...ENV, SHOPIFY_STORE: '' }, async () => assert.fail('no call')), /SHOPIFY_STORE/);
  // More pages promised but no cursor.
  const noCursor = async url => url.endsWith('access_token') ? { ok: true, status: 200, json: async () => ({ access_token: 't' }) }
    : { ok: true, status: 200, json: async () => ({ data: { customers: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } }) };
  await assert.rejects(readCounts(ENV, noCursor), /no next page/);
  // Endless pages.
  let n = 0;
  const endless = async url => url.endsWith('access_token') ? { ok: true, status: 200, json: async () => ({ access_token: 't' }) }
    : (n++, { ok: true, status: 200, json: async () => ({ data: { customers: { nodes: [], pageInfo: { hasNextPage: true, endCursor: `c${n}` } } } }) });
  await assert.rejects(readCounts(ENV, endless), /More than 100 pages/);
  assert.equal(n, MAX_PAGES);
});

// A copy of the files the counter reads, in a temporary folder.
function tmpRoot({ manual = 200, state, page } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bay-spots-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'spots.json'), JSON.stringify({ _about: 'x', total: 1000, manual }));
  if (state) { fs.mkdirSync(path.join(root, 'spots')); fs.writeFileSync(path.join(root, 'spots', 'state.json'), typeof state === 'string' ? state : JSON.stringify(state)); }
  if (page) { fs.mkdirSync(path.join(root, 'site', 'map'), { recursive: true }); fs.writeFileSync(path.join(root, 'site', 'map', 'spots.json'), page); }
  return root;
}
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (root, f) => fs.existsSync(path.join(root, f));
const quiet = () => { const out = []; return { out, log: s => out.push(s), err: s => out.push(s) }; };
const outputs = root => { const p = path.join(root, 'gh-output'); return { p, get: () => fs.existsSync(p) ? read(root, 'gh-output') : '' }; };

test('a first run writes the page\u2019s file, the state and a log line', async () => {
  const root = tmpRoot();
  const o = outputs(root);
  const { fetchFn } = fakeStore({ pages: FOUR });
  const code = await main({ root, env: { ...ENV, GITHUB_OUTPUT: o.p }, fetchFn, now: NOW, ...quiet() });
  assert.equal(code, 0);
  assert.equal(read(root, 'site/map/spots.json'), '{"open":796,"updated":"2026-12-19T10:07:00-05:00"}\n');
  const st = JSON.parse(read(root, 'spots/state.json'));
  assert.deepEqual(st, { open: 796, online: 4, tests: 0, manual_tagged: 0, held: 0, total: 1000, manual: 200, checked_at: '2026-12-19T10:07:00-05:00' });
  assert.match(read(root, 'spots/log.md'), /first count: open 796/);
  assert.equal(o.get(), 'changed=true\npublish=true\n');
});

test('hourly: nothing is written when nothing changed; the file is refreshed after 12 hours; --always always writes', async () => {
  const root = tmpRoot();
  const { fetchFn } = fakeStore({ pages: FOUR });
  await main({ root, env: ENV, fetchFn, now: NOW, ...quiet() });
  const before = ['site/map/spots.json', 'spots/state.json', 'spots/log.md'].map(f => read(root, f));
  const o = outputs(root);
  await main({ root, env: { ...ENV, GITHUB_OUTPUT: o.p }, fetchFn, now: LATER, ...quiet() });
  assert.deepEqual(['site/map/spots.json', 'spots/state.json', 'spots/log.md'].map(f => read(root, f)), before);
  assert.equal(o.get(), 'changed=false\npublish=false\n');
  await main({ root, env: ENV, fetchFn, now: new Date(NOW.getTime() + 13 * 3600e3), ...quiet() });
  assert.match(read(root, 'site/map/spots.json'), /"updated":"2026-12-19T23:07:00-05:00"/);
  await main({ root, argv: ['--always'], env: ENV, fetchFn, now: new Date(NOW.getTime() + 14 * 3600e3), ...quiet() });
  assert.match(read(root, 'site/map/spots.json'), /"updated":"2026-12-20T00:07:00-05:00"/);
  assert.equal(read(root, 'spots/log.md'), before[2], 'no log line without a change');
});

test('hourly: a changed number or a damaged page file is written at once', async () => {
  const st = { open: 796, online: 4, tests: 0, manual_tagged: 0, held: 0, total: 1000, manual: 200, checked_at: '2026-12-19T09:00:00-05:00' };
  const five = [[...FOUR[0], ...FOUR[1], { id: 'gid://shopify/Customer/7005', tags: ['waiting list'] }]];
  const root = tmpRoot({ state: st, page: '{"open":796,"updated":"2026-12-19T09:00:00-05:00"}\n' });
  await main({ root, env: ENV, fetchFn: fakeStore({ pages: five }).fetchFn, now: NOW, ...quiet() });
  assert.match(read(root, 'site/map/spots.json'), /^\{"open":795,/);
  assert.match(read(root, 'spots/log.md'), /open 796 → 795\./);
  const bad = tmpRoot({ state: st, page: 'not json' });
  await main({ root: bad, env: ENV, fetchFn: fakeStore({ pages: FOUR }).fetchFn, now: NOW, ...quiet() });
  assert.equal(read(bad, 'site/map/spots.json'), '{"open":796,"updated":"2026-12-19T10:07:00-05:00"}\n');
});

test('an unsubscribe between runs: the page keeps its number', async () => {
  const st = { open: 796, online: 4, tests: 0, manual_tagged: 0, held: 0, total: 1000, manual: 200, checked_at: '2026-12-19T09:00:00-05:00' };
  const root = tmpRoot({ state: st, page: '{"open":796,"updated":"2026-12-19T09:00:00-05:00"}\n' });
  const o = outputs(root);
  await main({ root, env: { ...ENV, GITHUB_OUTPUT: o.p }, fetchFn: fakeStore({ pages: [FOUR[0]] }).fetchFn, now: NOW, ...quiet() });
  assert.equal(read(root, 'site/map/spots.json'), '{"open":796,"updated":"2026-12-19T09:00:00-05:00"}\n', 'not rewritten');
  assert.equal(JSON.parse(read(root, 'spots/state.json')).held, 2);
  assert.match(read(root, 'spots/log.md'), /2 online sign-ups left the list/);
  assert.equal(o.get(), 'changed=true\npublish=false\n');
});

test('a lost state file never hands back held spots: the count starts from the published number', async () => {
  // spots/state.json is gone; the page shows 790 (6 spots held for
  // unsubscribes earlier); two more online sign-ups left since.
  const root = tmpRoot({ page: '{"open":790,"updated":"2026-12-19T09:00:00-05:00"}\n' });
  const o = outputs(root);
  const two = [[FOUR[0][0], FOUR[1][0]]];
  const code = await main({ root, env: { ...ENV, GITHUB_OUTPUT: o.p }, fetchFn: fakeStore({ pages: two }).fetchFn, now: NOW, ...quiet() });
  assert.equal(code, 0);
  assert.match(read(root, 'site/map/spots.json'), /^\{"open":790,/, 'not 798');
  const st = JSON.parse(read(root, 'spots/state.json'));
  assert.equal(st.open, 790);
  assert.equal(st.held, 8);
  assert.match(read(root, 'spots/log.md'), /no saved counts; started from the published number 790 \(held 8\)\./);
  assert.doesNotMatch(read(root, 'spots/log.md'), /first count/);
  // More sign-ups than the page allowed for still lower it.
  const r = nextSpots({ config: CONFIG, counts: c(20), prev: null, now: NOW, floorOpen: 790 });
  assert.equal(r.spots.open, 780);
  assert.equal(r.state.held, 0);
  assert.match(r.logLines.join('\n'), /open 790 → 780\./);
  // --reset (by hand only) starts afresh from the counts alone.
  const fresh = tmpRoot({ page: '{"open":790,"updated":"2026-12-19T09:00:00-05:00"}\n' });
  await main({ root: fresh, argv: ['--reset'], env: ENV, fetchFn: fakeStore({ pages: two }).fetchFn, now: NOW, ...quiet() });
  assert.match(read(fresh, 'site/map/spots.json'), /^\{"open":798,/);
  assert.match(read(fresh, 'spots/log.md'), /first count: open 798/);
});

test('any failure writes nothing, keeps the last good file and exits 1', async () => {
  const page = '{"open":796,"updated":"2026-12-19T09:00:00-05:00"}\n';
  const st = JSON.stringify({ open: 796, online: 4, tests: 0, manual_tagged: 0, held: 0, total: 1000, manual: 200, checked_at: 'x' });
  const runs = {
    'store refuses': [tmpRoot({ state: st, page }), fakeStore({ pages: FOUR, gqlStatus: 503 }).fetchFn],
    'bad config': [tmpRoot({ manual: 1200, state: st, page }), fakeStore({ pages: FOUR }).fetchFn],
    'damaged state': [tmpRoot({ state: '{"open":', page }), fakeStore({ pages: FOUR }).fetchFn],
  };
  for (const [k, [root, fetchFn]] of Object.entries(runs)) {
    const before = fs.readdirSync(root, { recursive: true }).sort().map(f => [f, fs.statSync(path.join(root, f)).isFile() ? read(root, f) : '']);
    const o = outputs(root);
    const q = quiet();
    const code = await main({ root, env: { ...ENV, GITHUB_OUTPUT: o.p }, fetchFn, now: NOW, ...q });
    assert.equal(code, 1, k);
    assert.match(q.out.join('\n'), /Nothing was written\./, k);
    assert.equal(o.get(), '', k);
    fs.rmSync(o.p, { force: true });
    const after = fs.readdirSync(root, { recursive: true }).sort().map(f => [f, fs.statSync(path.join(root, f)).isFile() ? read(root, f) : '']);
    assert.deepEqual(after, before, k);
  }
});

// The command itself, as the jobs run it, with a stand-in store loaded before
// it starts: what it prints holds counts only, never a secret, the store's
// address, a customer's id or tags, or the store's own words.
const SECRETS = ['secret-shop-q7', 'myshopify', 'client-id-SECRET-9', 'client-secret-SECRET-8', 'shpat_fake_exchanged_KEY_123', 'gid://', 'Customer/', '7001', '7002', 'private-tag-zeta', 'newsletter', 'Bay map'];

function runCli(root, { fail = false, actions = false } = {}) {
  const stub = path.join(root, 'stub.mjs');
  fs.writeFileSync(stub, `
    const pages = ${JSON.stringify(FOUR)};
    globalThis.fetch = async (url, init) => {
      if (${fail}) return { ok: false, status: 502, json: async () => ({ errors: 'bad gateway at ' + url }) };
      if (url.endsWith('/admin/oauth/access_token')) return { ok: true, status: 200, json: async () => ({ access_token: 'shpat_fake_exchanged_KEY_123', scope: 'read_customers' }) };
      const after = JSON.parse(init.body).variables.after;
      const i = after ? Number(after.slice(1)) : 0;
      return { ok: true, status: 200, json: async () => ({ data: { customers: { nodes: pages[i], pageInfo: { hasNextPage: i + 1 < pages.length, endCursor: i + 1 < pages.length ? 'c' + (i + 1) : null } } } }) };
    };`);
  const env = { PATH: process.env.PATH, ...ENV, ...(actions ? { GITHUB_ACTIONS: 'true' } : {}) };
  return spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, path.join(ROOT, 'src', 'spots.mjs'), '--root', root, '--now', NOW.toISOString()], { env, encoding: 'utf8' });
}

test('the command prints counts only, on success and on failure', () => {
  const root = tmpRoot();
  const ok = runCli(root);
  assert.equal(ok.status, 0, ok.stderr);
  const okText = ok.stdout + ok.stderr;
  for (const s of SECRETS) assert.ok(!okText.includes(s), `success output has no "${s}"`);
  assert.match(ok.stdout, /The First 1,000: 796 spots open \(total 1,000, manual 200, online 4, held 0;/);
  // Every line is plain words and numbers.
  for (const line of okText.trim().split('\n')) assert.match(line, /^[A-Za-z0-9 ,.;:()'\u2019→-]+$/, line);
  const bad = tmpRoot();
  const no = runCli(bad, { fail: true });
  assert.equal(no.status, 1);
  const noText = no.stdout + no.stderr;
  for (const s of SECRETS) assert.ok(!noText.includes(s), `failure output has no "${s}"`);
  assert.match(no.stderr, /Shopify refused the key request \(HTTP 502\)\. Nothing was written\./);
  assert.equal(exists(bad, 'site/map/spots.json'), false);
  assert.equal(exists(bad, 'spots/state.json'), false);
});

test('in GitHub Actions the secrets are masked before anything else is printed', () => {
  const r = runCli(tmpRoot(), { actions: true });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  const masks = lines.filter(l => l.startsWith('::add-mask::'));
  const rest = lines.filter(l => !l.startsWith('::add-mask::'));
  assert.ok(lines.slice(0, masks.length).every(l => l.startsWith('::add-mask::')), 'masks come first');
  for (const v of ['secret-shop-q7', 'secret-shop-q7.myshopify.com', 'client-secret-SECRET-8', 'shpat_fake_exchanged_KEY_123'])
    assert.ok(masks.includes(`::add-mask::${v}`), v);
  for (const s of SECRETS) assert.ok(!(rest.join('\n') + r.stderr).includes(s), s);
});

test('the files the counter writes hold counts only', async () => {
  const root = tmpRoot();
  await main({ root, env: ENV, fetchFn: fakeStore({ pages: FOUR }).fetchFn, now: NOW, ...quiet() });
  const all = ['site/map/spots.json', 'spots/state.json', 'spots/log.md'].map(f => read(root, f)).join('\n');
  for (const s of SECRETS) assert.ok(!all.includes(s), s);
});

test('the committed log has its header and holds no detail about a person', () => {
  const text = fs.readFileSync(path.join(ROOT, 'spots', 'log.md'), 'utf8');
  assert.match(text, /^# The First 1,000: spots open, log/);
  assert.doesNotMatch(text, /@|gid:|myshopify/);
});

test('the counter needs no installed packages (the hourly job runs it without npm ci)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'spots.mjs'), 'utf8');
  for (const [, from] of src.matchAll(/^import .* from '([^']+)';$/gm)) assert.ok(from.startsWith('node:') || from.startsWith('./'), from);
  assert.ok(fs.readFileSync(path.join(ROOT, 'src', 'time.mjs'), 'utf8').split('\n').filter(l => l.startsWith('import ')).length === 0);
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'src', 'spots.mjs')]);
});

// The online number set by hand (Corey, 18 Dec 2026: "just give me the number").
test('online number set by hand: 1,000 - 200 - 4 = 796, and the store is never read', async () => {
  const root = tmpRoot();
  fs.writeFileSync(path.join(root, 'config', 'spots.json'), JSON.stringify({ total: 1000, manual: 200, online_by_hand: 4 }));
  let called = 0; const out = [];
  const code = await main({ root, env: {}, fetchFn: async () => { called++; throw new Error('no'); }, now: new Date('2026-12-18T21:00:00Z'), argv: ['--always'], log: s => out.push(s), err: s => out.push(s) });
  assert.equal(code, 0, out.join('\n'));
  assert.equal(called, 0, 'no key needed, nothing sent to the store');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'site', 'map', 'spots.json'), 'utf8')), { open: 796, updated: '2026-12-18T16:00:00-05:00' });
  assert.match(out.join('\n'), /set by hand, the store not read/);
  assert.match(fs.readFileSync(path.join(root, 'spots', 'log.md'), 'utf8'), /online 4, set by hand\)/);
  // Next run with a lower hand number: applied (logged), never held.
  fs.writeFileSync(path.join(root, 'config', 'spots.json'), JSON.stringify({ total: 1000, manual: 200, online_by_hand: 2 }));
  assert.equal(await main({ root, env: {}, fetchFn: async () => { throw new Error('no'); }, now: new Date('2026-12-19T21:00:00Z'), argv: ['--always'], log() {}, err() {} }), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'site', 'map', 'spots.json'), 'utf8')).open, 798);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'spots', 'state.json'), 'utf8')).held, 0);
});
test('online number set by hand: an owner lowering it raises the number, logged, nothing held', () => {
  const prev = { open: 796, online: 4, tests: 0, manual_tagged: 0, held: 0, total: 1000, manual: 200 };
  const r = nextSpots({ config: { total: 1000, manual: 200, online_by_hand: 2 }, counts: { online: 2, tests: 0, manualTagged: 0 }, prev, now: new Date('2026-12-19T15:00:00Z') });
  assert.equal(r.spots.open, 798);
  assert.equal(r.state.held, 0);
  assert.match(r.logLines.join(''), /open 796 → 798\. The online number set by hand changed from 4 to 2\./);
  assert.equal(nextSpots({ config: { total: 1000, manual: 200, online_by_hand: 900 }, counts: { online: 900, tests: 0, manualTagged: 0 }, prev, now: new Date() }).spots.open, 0);
  assert.throws(() => checkConfig({ total: 1000, manual: 200, online_by_hand: -1 }));
  assert.throws(() => checkConfig({ total: 1000, manual: 200, online_by_hand: 4.5 }));
});

// The First 1,000: how many spots are still open (owners' decision, Corey,
// 18 Dec 2026).
//
// The offer is "The First 1,000": one week early + 15% off the first drop.
// 200 people signed up by hand before the online list opened. They are kept
// as one number in config/spots.json (with the total, 1,000), separate from
// the online sign-ups so the owners can see where sign-ups came from. No
// names or contact details are ever kept in this repository.
//
//   open = 1,000 - manual - online - held, never below 0
//
// online: customers in the store tagged "waiting list" who are subscribed to
// email, leaving out anyone also tagged "test" (the owners' own test sign-ups)
// or "manual" (a hand sign-up the owners also entered in the store, already
// in the manual number, so nobody is counted twice).
//
// held: when someone unsubscribes or is deleted, the number shown stays where
// it was (owner, 18 Dec 2026): the spot is not handed back. So the number
// only goes up when the owners change config/spots.json, or tag a sign-up
// "test" or "manual" (the online count falls and the tagged count rises by
// the same amount). Every change of the number, and every held drop, is
// written to spots/log.md.
//
// Files:
//   config/spots.json    the owners' numbers: total and manual (public)
//   site/map/spots.json  the page's file: { "open": n, "updated": time } only
//   spots/state.json     counts only, to compare the next run with
//   spots/log.md         one line for each change
//
// `node src/spots.mjs [--always] [--reset] [--now ISO]` reads the store (read only,
// customer ids and tags only, never names, emails or anything else) and writes
// the files. --always (the Bay report's three updates a day) rewrites the
// page's file with a fresh time; without it (the hourly count) the page's file
// is rewritten only when the number changed, the file is missing or unreadable,
// or it is more than 12 hours old. If anything fails, nothing is written, the
// reason is printed and it exits 1: the last good file stays and no guess is
// ever written. With no spots/state.json the count starts from the number
// the page's file shows (never above it); --reset (by hand only) starts
// afresh from the counts alone. It prints counts only: never a key, the store's address, a
// customer's id or tags, or anything the store answered.
//
// Secrets (GitHub Actions, given to the step as environment variables):
// SHOPIFY_STORE (the store's xxx.myshopify.com address), SHOPIFY_CLIENT_ID and
// SHOPIFY_CLIENT_SECRET (the store's read-only app). SHOPIFY_ADMIN_TOKEN, if
// set, is used instead of the app's id and secret.
//
// Only node's own modules and fetch: the hourly job needs no npm install.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mdStamp } from './time.mjs';

export const API_VERSION = '2026-10';
export const SEARCH = "tag:'waiting list' AND accepts_marketing:true";
export const PAGE_SIZE = 250;
export const MAX_PAGES = 100;
const REFRESH_MS = 12 * 3600 * 1000;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FILES = {
  config: 'config/spots.json',
  spots: 'site/map/spots.json',
  state: 'spots/state.json',
  log: 'spots/log.md',
};

// An error whose message is ours and safe to print (no store answer in it).
export class SpotsError extends Error {}
const fail = msg => { throw new SpotsError(msg); };

const isInt = n => Number.isInteger(n);

// The owners' numbers from config/spots.json, checked.
export function checkConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) fail('config/spots.json is not a JSON object.');
  const { total, manual } = c;
  if (!isInt(total) || total <= 0 || total > 100000) fail('config/spots.json: "total" must be a whole number above 0.');
  if (!isInt(manual) || manual < 0 || manual > total) fail('config/spots.json: "manual" must be a whole number from 0 to "total".');
  // The online sign-ups set by hand (Corey, 18 Dec 2026: "just give me the
  // number", until the store's key is set up). While it is there, the store is
  // not read: this number is used as it is. Remove it (or set it to null) to
  // count from the store again.
  const hand = c.online_by_hand !== undefined ? c.online_by_hand : c.onlineByHand;
  if (hand != null && (!isInt(hand) || hand < 0)) fail('config/spots.json: "online_by_hand" must be a whole number, or be removed to count from the store.');
  return { total, manual, onlineByHand: hand ?? null };
}

export function loadConfig(root = ROOT) {
  let text;
  try { text = fs.readFileSync(path.join(root, FILES.config), 'utf8'); } catch { fail('config/spots.json could not be read.'); }
  let c;
  try { c = JSON.parse(text); } catch { fail('config/spots.json is not valid JSON.'); }
  return checkConfig(c);
}

const STATE_KEYS = ['open', 'online', 'tests', 'manual_tagged', 'held', 'total', 'manual'];

// The last run's counts, or null when there are none. A damaged state file
// is refused (fix or remove it by hand). A missing one is a first count, but
// when the page's file already shows a number, main() starts from that
// number (floorOpen below), so losing the state file can never hand back
// spots held for unsubscribes: the number cannot jump up. `--reset` starts
// afresh from the counts alone, by hand only.
export function readState(root = ROOT) {
  const p = path.join(root, FILES.state);
  if (!fs.existsSync(p)) return null;
  let s;
  try { s = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { fail('spots/state.json is not valid JSON; fix or remove it by hand.'); }
  if (!s || typeof s !== 'object' || STATE_KEYS.some(k => !isInt(s[k]) || s[k] < 0)) fail('spots/state.json is not as expected; fix or remove it by hand.');
  return s;
}

const n = x => x.toLocaleString('en-US');
const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : many}`;

// The next number from this run's counts and the last run's state. Pure.
//   counts: { online, tests, manualTagged }
//   prev:   the last state, or null for the first run
//   floorOpen: with no prev, the number the page already shows (or null):
//          the first count is then never higher than it
// Returns { spots, state, logLines, rose, reason }.
export function nextSpots({ config, counts, prev, now, floorOpen = null }) {
  const { total, manual, onlineByHand } = checkConfig(config);
  // An online number set by hand is the owners' own: a change to it is theirs,
  // never an unsubscribe to hold.
  const byHand = onlineByHand != null;
  const { online, tests, manualTagged } = counts;
  for (const [k, v] of Object.entries({ online, tests, manualTagged }))
    if (!isInt(v) || v < 0) throw new Error(`count ${k} is not a whole number`);
  const stamp = mdStamp(now);
  let held = prev ? prev.held : 0;
  const fromPage = !prev && !byHand && isInt(floorOpen) && floorOpen >= 0;
  if (fromPage && !byHand) held = Math.max(0, total - manual - online - floorOpen);
  const lines = [];
  const reasons = [];
  let explained = 0, unexplained = 0;
  if (prev) {
    const drop = byHand ? 0 : Math.max(prev.online - online, 0);
    const newTests = Math.max(0, tests - prev.tests);
    const newManual = Math.max(0, manualTagged - prev.manual_tagged);
    explained = Math.min(drop, newTests + newManual);
    unexplained = drop - explained;
    held += unexplained;
    if (prev.manual !== manual) reasons.push(`The manual number changed from ${n(prev.manual)} to ${n(manual)}.`);
    if (prev.total !== total) reasons.push(`The total changed from ${n(prev.total)} to ${n(total)}.`);
    if (byHand && prev.online !== online) reasons.push(`The online number set by hand changed from ${n(prev.online)} to ${n(online)}.`);
    if (explained > 0) {
      const t = Math.min(explained, newTests), m = explained - t;
      if (t) reasons.push(`${plural(t, 'sign-up was', 'sign-ups were')} tagged "test" and left the online count.`);
      if (m) reasons.push(`${plural(m, 'sign-up was', 'sign-ups were')} tagged "manual" (already in the manual number) and left the online count.`);
    }
  }
  const open = Math.max(0, total - manual - online - held);
  const state = { open, online, tests, manual_tagged: manualTagged, held, total, manual, checked_at: stamp };
  const spots = { open, updated: stamp };
  const configChanged = !!prev && (prev.manual !== manual || prev.total !== total || (byHand && prev.online !== online));
  const rose = !!prev && open > prev.open;
  // A rise is possible only from a change of the owners' numbers or a newly
  // tagged "test" or "manual" sign-up; anything else is a fault in this file.
  if (rose && !configChanged && explained === 0) throw new Error('the number rose with no reason');
  if (fromPage) {
    lines.push(`- ${stamp}: no saved counts; started from the published number ${n(floorOpen)} (held ${n(held)}).`);
    if (open !== floorOpen) lines.push(`- ${stamp}: open ${n(floorOpen)} → ${n(open)}.`);
  } else if (!prev) {
    lines.push(`- ${stamp}: first count: open ${n(open)} (total ${n(total)}, manual ${n(manual)}, online ${n(online)}${byHand ? ', set by hand' : ''}).`);
  } else {
    if (unexplained > 0)
      lines.push(`- ${stamp}: ${plural(unexplained, 'online sign-up', 'online sign-ups')} left the list (unsubscribed or deleted); the spot${unexplained === 1 ? ' is' : 's are'} not handed back (held ${n(held)}).`);
    if (open !== prev.open)
      lines.push(`- ${stamp}: open ${n(prev.open)} → ${n(open)}.${reasons.length ? ' ' + reasons.join(' ') : ''}`);
    else if (reasons.length)
      lines.push(`- ${stamp}: open stays ${n(open)}. ${reasons.join(' ')}`);
  }
  return { spots, state, logLines: lines, rose, reason: reasons.join(' ') };
}

// The store's address from the secret: "xxx.myshopify.com", with or without
// https:// and a trailing slash, or the bare handle "xxx".
export function storeHost(raw) {
  let s = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (s && !s.includes('.')) s += '.myshopify.com';
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s)) fail('SHOPIFY_STORE is missing or is not a store address (xxx.myshopify.com).');
  return s;
}

const timeout = () => AbortSignal.timeout(30000);

async function call(fetchFn, url, init, what) {
  let res;
  // The network error's own text can name the store's address: never shown.
  try { res = await fetchFn(url, { ...init, signal: timeout() }); } catch { fail(`Could not reach Shopify (${what}).`); }
  if (!res.ok) fail(`Shopify refused the ${what} (HTTP ${res.status}).`);
  try { return await res.json(); } catch { fail(`Shopify's answer to the ${what} was not JSON.`); }
}

// A read-only key: the one given, or one from the app's id and secret.
export async function getToken(env, host, fetchFn) {
  if (env.SHOPIFY_ADMIN_TOKEN) return env.SHOPIFY_ADMIN_TOKEN;
  if (!env.SHOPIFY_CLIENT_ID || !env.SHOPIFY_CLIENT_SECRET) fail('SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET (or SHOPIFY_ADMIN_TOKEN) are not set.');
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: env.SHOPIFY_CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET });
  const j = await call(fetchFn, `https://${host}/admin/oauth/access_token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'nvr-bay-report' }, body: body.toString(),
  }, 'key request');
  if (!j || typeof j.access_token !== 'string' || !j.access_token) fail('Shopify gave no key.');
  return j.access_token;
}

const QUERY = `query Spots($after: String) {
  customers(first: ${PAGE_SIZE}, after: $after, query: ${JSON.stringify(SEARCH)}) {
    nodes { id tags }
    pageInfo { hasNextPage endCursor }
  }
}`;

// Sort the customers into the three counts. Ids are used only here, in
// memory, so a customer is never counted twice; they are never kept.
export function classify(nodes) {
  const seen = new Set();
  const c = { online: 0, tests: 0, manualTagged: 0 };
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !Array.isArray(node.tags)) fail('Shopify sent a customer without an id or tags.');
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    const tags = new Set(node.tags.map(t => String(t).trim().toLowerCase()));
    if (!tags.has('waiting list')) continue;
    if (tags.has('test')) c.tests++;
    else if (tags.has('manual')) c.manualTagged++;
    else c.online++;
  }
  return c;
}

// Every waiting-list customer subscribed to email, page by page.
export async function readCounts(env, fetchFn) {
  const host = storeHost(env.SHOPIFY_STORE);
  const token = await getToken(env, host, fetchFn);
  if (env.GITHUB_ACTIONS === 'true' && token !== env.SHOPIFY_ADMIN_TOKEN) process.stdout.write(`::add-mask::${token}\n`);
  const nodes = [];
  let after = null;
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) fail(`More than ${MAX_PAGES} pages of customers; stopped.`);
    const j = await call(fetchFn, `https://${host}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-shopify-access-token': token, 'user-agent': 'nvr-bay-report' },
      body: JSON.stringify({ query: QUERY, variables: { after } }),
    }, 'customer read');
    if (j?.errors) fail('Shopify answered the customer read with errors.');
    const search = j?.extensions?.search;
    if (Array.isArray(search) && search.some(s => Array.isArray(s?.warnings) && s.warnings.length)) fail('Shopify warned that the customer search was not understood.');
    const conn = j?.data?.customers;
    if (!conn || !Array.isArray(conn.nodes) || !conn.pageInfo) fail('Shopify\u2019s answer had no customer list.');
    nodes.push(...conn.nodes);
    if (!conn.pageInfo.hasNextPage) break;
    if (!conn.pageInfo.endCursor) fail('Shopify said there were more customers but gave no next page.');
    after = conn.pageInfo.endCursor;
  }
  return classify(nodes);
}

// The page's file as it is now: { open, updated } or null.
function readPageFile(root) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, FILES.spots), 'utf8'));
    if (!isInt(j?.open) || j.open < 0 || typeof j.updated !== 'string' || Number.isNaN(Date.parse(j.updated))) return null;
    return j;
  } catch { return null; }
}

const sameCounts = (a, b) => !!a && !!b && STATE_KEYS.every(k => a[k] === b[k]);

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, p);
}

// One run. Returns the exit code. Everything is read and worked out first;
// only then are the files written.
export async function main({ root = ROOT, argv = [], env = process.env, fetchFn = globalThis.fetch, now = new Date(),
  log = s => process.stdout.write(s + '\n'), err = s => process.stderr.write(s + '\n') } = {}) {
  // Hide the secrets in the job's log before anything else is printed.
  if (env.GITHUB_ACTIONS === 'true') {
    for (const v of [env.SHOPIFY_STORE, env.SHOPIFY_ADMIN_TOKEN, env.SHOPIFY_CLIENT_SECRET, env.SHOPIFY_CLIENT_ID])
      if (v && String(v).trim()) process.stdout.write(`::add-mask::${String(v).trim()}\n`);
    try { process.stdout.write(`::add-mask::${storeHost(env.SHOPIFY_STORE)}\n`); } catch {}
  }
  const always = argv.includes('--always');
  try {
    const config = loadConfig(root);
    const prev = readState(root);
    // With the online number set by hand, the store is not read at all.
    const counts = config.onlineByHand != null
      ? { online: config.onlineByHand, tests: prev ? prev.tests : 0, manualTagged: prev ? prev.manual_tagged : 0 }
      : await readCounts(env, fetchFn);
    const page = readPageFile(root);
    // No saved counts but a published number: start from it, never above it.
    const floorOpen = !prev && page && !argv.includes('--reset') ? page.open : null;
    const r = nextSpots({ config, counts, prev, now, floorOpen });
    const age = page ? now.getTime() - Date.parse(page.updated) : Infinity;
    const publish = always || !page || page.open !== r.spots.open || age > REFRESH_MS || age < -10 * 60000;
    const writeState = publish || !sameCounts(prev, r.state);
    if (publish) writeAtomic(path.join(root, FILES.spots), JSON.stringify(r.spots) + '\n');
    if (writeState) writeAtomic(path.join(root, FILES.state), JSON.stringify(r.state, null, 2) + '\n');
    if (r.logLines.length) {
      const lp = path.join(root, FILES.log);
      fs.mkdirSync(path.dirname(lp), { recursive: true });
      fs.appendFileSync(lp, r.logLines.join('\n') + '\n');
    }
    const changed = publish || writeState || r.logLines.length > 0;
    log(`The First 1,000: ${n(r.spots.open)} spots open (total ${n(config.total)}, manual ${n(config.manual)}, online ${n(counts.online)}${config.onlineByHand != null ? ' set by hand, the store not read' : ''}, held ${n(r.state.held)}; left out as tests ${n(counts.tests)}, as already in the manual number ${n(counts.manualTagged)}).`);
    if (prev && r.spots.open !== prev.open) log(`Changed from ${n(prev.open)}.${r.reason ? ' ' + r.reason : ''}`);
    log(publish ? 'The page\u2019s file was written.' : 'The page\u2019s file is unchanged.');
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `changed=${changed}\npublish=${publish}\n`);
    return 0;
  } catch (e) {
    // Only our own messages are printed: nothing the store answered.
    err(e instanceof SpotsError ? `The spots were not counted: ${e.message} Nothing was written.`
      : `The spots were not counted: unexpected ${e?.name || 'error'}. Nothing was written.`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const now = at('--now') ? new Date(at('--now')) : new Date();
  // --root is for the tests only: a copy of the repository to work in.
  const root = at('--root') ? path.resolve(at('--root')) : ROOT;
  process.exitCode = await main({ root, argv, now });
}

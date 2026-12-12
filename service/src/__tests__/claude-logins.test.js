// Board 1403: the Claude sign-ins, the owner's order, and the next one taking over at a limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-logins-'));
const L = await import('../claude-logins.js');

const env = { SystemDrive: 'C:' };
function fakeFs(creds, dirs = {}) {
  return {
    readdirSync: (p) => { if (p === 'C:\\Users') return ['Public', 'owner']; if (p in dirs) return dirs[p]; throw new Error('none'); },
    statSync: (p) => { if (!(p in creds)) throw new Error('none'); return { mtimeMs: creds[p] }; },
  };
}
const MAIN = 'C:\\Users\\owner\\.claude';
const OWN = 'C:\\Users\\owner\\.claude-pan';
const SPARE = 'C:\\Users\\owner\\.claude-spare';

test('every sign-in is found: the one made for ΠAN first, then newest first', () => {
  const fsx = fakeFs({ [`${MAIN}\\.credentials.json`]: 100, [`${OWN}\\.credentials.json`]: 50, [`${SPARE}\\.credentials.json`]: 200 },
    { 'C:\\Users\\owner': ['.claude', '.claude-pan', '.claude-spare', 'Documents'] });
  assert.deepEqual(L.findLogins(env, fsx).map((l) => l.dir), [OWN, SPARE, MAIN]);
});

test('a folder without credentials is not a sign-in', () => {
  const fsx = fakeFs({ [`${MAIN}\\.credentials.json`]: 100 }, { 'C:\\Users\\owner': ['.claude', '.claude-old'] });
  assert.deepEqual(L.findLogins(env, fsx).map((l) => l.dir), [MAIN]);
});

test('the owner\'s order comes first; the rest keep the built-in order', () => {
  const logins = [{ dir: OWN }, { dir: SPARE }, { dir: MAIN }];
  assert.deepEqual(L.orderLogins(logins, [MAIN]).map((l) => l.dir), [MAIN, OWN, SPARE]);
  assert.deepEqual(L.orderLogins(logins, [SPARE.toUpperCase(), MAIN]).map((l) => l.dir), [SPARE, MAIN, OWN]);
});

test('a sign-in at its limit hands over to the next; back to the first once the time passes', () => {
  const logins = [{ dir: OWN }, { dir: MAIN }];
  const now = 1_000_000;
  assert.equal(L.pickLogin(logins, { order: [], limits: {} }, now).dir, OWN);
  assert.equal(L.pickLogin(logins, { order: [], limits: { [OWN]: now + 60_000 } }, now).dir, MAIN);
  assert.equal(L.pickLogin(logins, { order: [], limits: { [OWN]: now + 60_000 } }, now + 61_000).dir, OWN);
  // All used up: the first, so the line says why.
  assert.equal(L.pickLogin(logins, { order: [], limits: { [OWN]: now + 1, [MAIN]: now + 1 } }, now).dir, OWN);
  assert.equal(L.pickLogin([], {}, now), null);
});

test('marks are kept in settings, one per sign-in, and a good answer clears its own', () => {
  const now = Date.now();
  L.markLimited(OWN, now + 60_000, now);
  L.markLimited(MAIN, now + 120_000, now);
  assert.equal(L.loginLimited(OWN, now), true);
  assert.equal(L.loginLimited(MAIN, now), true);
  L.clearLimited(OWN);
  assert.equal(L.loginLimited(OWN, now), false);
  assert.equal(L.loginLimited(MAIN, now), true);
  L.clearLimited(MAIN);
  assert.equal(L.loginLimited(MAIN, now), false);
});

test('one tap puts a sign-in first and keeps the others behind it', () => {
  const fsx = fakeFs({ [`${MAIN}\\.credentials.json`]: 100, [`${OWN}\\.credentials.json`]: 50, [`${SPARE}\\.credentials.json`]: 20 },
    { 'C:\\Users\\owner': ['.claude', '.claude-pan', '.claude-spare'] });
  assert.equal(L.useFirst(MAIN, env, fsx), true);
  assert.deepEqual(L.loginPrefs().order, [MAIN, OWN, SPARE]);
  assert.equal(L.currentLogin(env, fsx, Date.now(), L.loginPrefs()), MAIN);
  assert.equal(L.useFirst('C:\\Users\\owner\\.claude-gone', env, fsx), false);
});

test('the account shows only masked, from the folder or the home .claude.json', () => {
  const files = {
    [`${OWN}\\.claude.json`]: JSON.stringify({ oauthAccount: { emailAddress: 'second.person@example.com', planDisplayName: 'Max' } }),
    'C:\\Users\\owner\\.claude.json': JSON.stringify({ oauthAccount: { emailAddress: 'main@example.com' } }),
  };
  const read = (p) => { if (p in files) return files[p]; throw new Error('none'); };
  assert.deepEqual(L.accountOf(OWN, read), { email: 'se…@example.com', plan: 'Max' });
  assert.deepEqual(L.accountOf(MAIN, read), { email: 'ma…@example.com', plan: '' });
  assert.deepEqual(L.accountOf(SPARE, read), { email: '', plan: '' });
});

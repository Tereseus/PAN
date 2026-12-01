// Connect OpenRouter by PKCE, no key shown (board 1127). OpenRouter itself is a stand-in here.
// Usage: node service/src/__tests__/openrouter-connect.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-orconnect-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { pkcePair, startConnect, finishConnect, _pendingCount, OPENROUTER_KEYS } = await import('../openrouter-connect.js');

let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await test('S256 challenge from the verifier (RFC 7636 example)', () => {
  // RFC 7636 appendix B: these 32 bytes give this verifier and challenge.
  const bytes = Buffer.from([116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121]);
  const { verifier, challenge } = pkcePair(bytes);
  assert.equal(verifier, 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

await test('the start page goes to openrouter.ai and comes back to localhost', () => {
  const { url, nonce } = startConnect('http://localhost:7777');
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://openrouter.ai/auth');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('callback_url'), `http://localhost:7777/api/v1/setup/smart-model/openrouter/callback?nonce=${nonce}`);
});

await test('the code is traded with the verifier, the key kept, never returned', async () => {
  const { url, nonce } = startConnect('http://localhost:7777');
  const challenge = new URL(url).searchParams.get('code_challenge');
  let sent, saved;
  const fetchImpl = async (to, opts) => { sent = { to, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ key: 'sk-or-test' }) }; };
  const r = await finishConnect({ code: 'abc', nonce }, { fetchImpl, save: (k) => { saved = k; } });
  assert.deepEqual(r, { ok: true });
  assert.equal(sent.to, OPENROUTER_KEYS);
  assert.equal(sent.body.code, 'abc');
  assert.equal(sent.body.code_challenge_method, 'S256');
  const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(b64url(createHash('sha256').update(sent.body.code_verifier).digest()), challenge);
  assert.equal(saved, 'sk-or-test');
});

await test('a used or unknown link is refused, in plain words', async () => {
  const { nonce } = startConnect('http://localhost:7777');
  const fetchImpl = async () => ({ ok: true, json: async () => ({ key: 'k' }) });
  assert.equal((await finishConnect({ code: 'a', nonce }, { fetchImpl, save: () => {} })).ok, true);
  const again = await finishConnect({ code: 'a', nonce }, { fetchImpl, save: () => {} });
  assert.equal(again.ok, false);
  assert.match(again.error, /old or was already used/);
  assert.equal((await finishConnect({ code: 'a', nonce: 'made-up' }, { fetchImpl, save: () => {} })).ok, false);
});

await test('OpenRouter says no: nothing kept', async () => {
  const { nonce } = startConnect('http://localhost:7777');
  let saved = null;
  const r = await finishConnect({ code: 'a', nonce }, { fetchImpl: async () => ({ ok: false, status: 403 }), save: (k) => { saved = k; } });
  assert.equal(r.ok, false);
  assert.match(r.error, /403/);
  assert.equal(saved, null);
});

await test('a connect left open expires after 10 minutes', async () => {
  const t0 = Date.now();
  const { nonce } = startConnect('http://localhost:7777', { now: t0 });
  const r = await finishConnect({ code: 'a', nonce }, { now: t0 + 11 * 60_000, fetchImpl: async () => { throw new Error('should not call'); }, save: () => {} });
  assert.equal(r.ok, false);
  assert.ok(_pendingCount() >= 0);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

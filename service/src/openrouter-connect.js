// "Connect OpenRouter" for the smart model (board 1127; install plan 3a, choice 2). One click: the
// hub makes a PKCE pair (S256), the person signs in on openrouter.ai and approves (they can set a
// credit limit on that page), OpenRouter sends the browser back to the hub with a code, and the hub
// trades the code for a key it keeps (setting openrouter_api_key, in the encrypted database). The
// person never sees or copies a key. Docs: https://openrouter.ai/docs/guides/overview/auth/oauth
//
// The way back is http://localhost:<port>, which OpenRouter allows: so the connect runs in a browser
// on the hub computer itself (PAN Setup, the hub's own Settings page). Nothing of his goes to
// OpenRouter here; what goes there later is only what the smart model is asked (router.js).

import { randomBytes, createHash } from 'crypto';
import { run } from './db.js';
import { getSecret } from './secrets.js';

export const OPENROUTER_AUTH = 'https://openrouter.ai/auth';
export const OPENROUTER_KEYS = 'https://openrouter.ai/api/v1/auth/keys';
// The default smart model through OpenRouter: the ΠAN cloud bench, Nov 28 (76 made-up and public
// lines): DeepSeek V4.1 Flash 96% right, 0.70 s a whole answer, about $0.94 a month at 130 turns a day.
export const OPENROUTER_DEFAULT = 'openrouter:deepseek/deepseek-v4.1-flash';
const KEY_SETTING = 'openrouter_api_key';
const PENDING_MS = 10 * 60_000;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE: a random verifier and its S256 challenge (RFC 7636). */
export function pkcePair(bytes = randomBytes(32)) {
  const verifier = b64url(bytes);
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

// One pending connect per nonce, gone after 10 minutes or once used.
const pending = new Map();
function sweep(now) { for (const [n, p] of pending) if (now - p.at > PENDING_MS) pending.delete(n); }

/**
 * Starts a connect. `callbackBase` is this hub as the browser on this computer reaches it
 * (http://localhost:7777). Returns the OpenRouter page to open.
 */
export function startConnect(callbackBase, { now = Date.now(), bytes } = {}) {
  sweep(now);
  const { verifier, challenge } = pkcePair(bytes);
  const nonce = b64url(randomBytes(12));
  pending.set(nonce, { verifier, at: now });
  const back = `${String(callbackBase).replace(/\/$/, '')}/api/v1/setup/smart-model/openrouter/callback?nonce=${nonce}`;
  const url = `${OPENROUTER_AUTH}?callback_url=${encodeURIComponent(back)}&code_challenge=${challenge}&code_challenge_method=S256`;
  return { url, nonce };
}

/**
 * OpenRouter sent the browser back with `code`. Trades it for a key and keeps the key.
 * Returns { ok: true } or { ok: false, error } in plain words; never the key.
 */
export async function finishConnect({ code, nonce }, { fetchImpl = fetch, now = Date.now(), save = saveKey } = {}) {
  sweep(now);
  const p = pending.get(String(nonce || ''));
  if (!p) return { ok: false, error: 'This sign in link is old or was already used. Start again from the smart model screen.' };
  pending.delete(String(nonce));
  if (!code) return { ok: false, error: 'OpenRouter did not send a code back. Start again from the smart model screen.' };
  let r;
  try {
    r = await fetchImpl(OPENROUTER_KEYS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(code), code_verifier: p.verifier, code_challenge_method: 'S256' }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) { return { ok: false, error: `Could not reach OpenRouter (${e.message}).` }; }
  if (!r.ok) return { ok: false, error: `OpenRouter said no (${r.status}). Start again from the smart model screen.` };
  let key = '';
  try { key = String((await r.json())?.key || '').trim(); } catch {}
  if (!key) return { ok: false, error: 'OpenRouter sent no key back. Start again from the smart model screen.' };
  save(key);
  return { ok: true };
}

function saveKey(key) {
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (:k, :v, datetime('now','localtime'))", { ':k': KEY_SETTING, ':v': key });
}

/** True when this hub holds an OpenRouter key (env or settings), without reading it out. */
export function openRouterConnected() {
  try { return !!getSecret(KEY_SETTING); } catch { return false; }
}

/** Tests: how many connects are waiting. */
export function _pendingCount() { return pending.size; }

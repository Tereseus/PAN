// Connect Home Assistant from the phone (board 1278, the owner Dec 6: a voice ask to switch a plug
// got "not set up", though HA had run on the hub for months). Nothing to copy: ΠAN finds HA
// by itself, the person signs in once with their own HA login on ΠAN's own screen, and ΠAN keeps a
// long-lived key of its own. The password goes to HA once and is never kept or written to a log.
//
// HA's own sign in, as its web page does it (developers.home-assistant.io, auth_api):
//   POST /auth/login_flow                 { client_id, handler: ['homeassistant', null], redirect_uri }
//   POST /auth/login_flow/<flow_id>       { username, password, client_id }   (then { code } for a second step)
//   POST /auth/token                      grant_type=authorization_code, code, client_id
//   websocket auth/long_lived_access_token { client_name, lifespan }
// The short sign in is revoked afterwards; only the long-lived key stays (settings hass_token,
// stripped from every settings read by secrets.js).
//
// Finding HA: the setting first, then this computer's usual places. On this hub HA runs in a
// Hyper-V VM that serves on port 80, reached through a port forward on the hub (Dec 6: ΠAN looked
// on 8123 only and found nothing).

import { getSecret } from './secrets.js';
import { get } from './db.js';
import { haStatus, setHaConfig, startHaEventStream, stopHaEventStream } from './home-assistant.js';

const CLIENT_ID = 'http://127.0.0.1:7777/';
const REDIRECT = 'http://127.0.0.1:7777/ha-done';
const PLACES = ['http://127.0.0.1:8123', 'http://127.0.0.1', 'http://homeassistant.local:8123', 'http://homeassistant.local'];

const flows = new Map();   // flow_id -> { base, at }

function savedUrl() {
  try { return String(get("SELECT value FROM settings WHERE key = 'ha_url'")?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; }
}

/** Pure: whether a manifest.json answer is Home Assistant's. */
export function isHaManifest(m) {
  return !!m && typeof m === 'object' && /home assistant/i.test(String(m.name || ''));
}

/** Where Home Assistant answers, or null. Tries the saved address first. */
export async function findHa({ places = PLACES, fetchFn = fetch } = {}) {
  const tries = [...new Set([savedUrl(), ...places].filter(Boolean).map((u) => u.replace(/\/+$/, '')))];
  for (const base of tries) {
    try {
      const r = await fetchFn(`${base}/manifest.json`, { signal: AbortSignal.timeout(2500) });
      if (r.ok && isHaManifest(await r.json())) return base;
    } catch {}
  }
  return null;
}

/** Pure: what one answer of HA's login flow means. */
export function readFlow(x) {
  if (!x || typeof x !== 'object') return { error: 'Home Assistant gave no answer.' };
  if (x.type === 'create_entry' && x.result) return { code: x.result };
  if (x.type === 'form') {
    const err = x.errors?.base;
    if (err === 'invalid_auth') return { error: 'That name or password is not right.', flow_id: x.flow_id, again: true };
    if (err === 'invalid_code') return { error: 'That code is not right.', flow_id: x.flow_id, need: 'code' };
    if (err) return { error: `Home Assistant said: ${err}.`, flow_id: x.flow_id, again: true };
    if (x.step_id === 'mfa') return { flow_id: x.flow_id, need: 'code' };
    return { flow_id: x.flow_id, need: 'login' };
  }
  if (x.type === 'abort') return { error: `Home Assistant stopped the sign in (${x.reason || 'no reason given'}).` };
  const said = String(x.message || x.type || Object.keys(x).join(', ') || '').slice(0, 120);
  return { error: `Home Assistant answered in a way ΠAN does not know${said ? ` (${said})` : ''}.` };
}

async function post(url, body, { form = false, fetchFn = fetch } = {}) {
  const r = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
    body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}

/** A long-lived key from a short access token, over HA's websocket. */
function longLivedKey(base, accessToken) {
  return new Promise((resolve, reject) => {
    import('ws').then(({ default: WebSocket }) => {
      const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/websocket');
      const done = (fn, v) => { try { ws.close(); } catch {} fn(v); };
      const timer = setTimeout(() => done(reject, new Error('Home Assistant did not answer in time')), 15_000);
      ws.on('message', (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
        else if (m.type === 'auth_invalid') { clearTimeout(timer); done(reject, new Error('Home Assistant did not take the sign in')); }
        else if (m.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, type: 'auth/long_lived_access_token', client_name: 'ΠAN', lifespan: 3650 }));
        else if (m.type === 'result' && m.id === 1) {
          clearTimeout(timer);
          if (m.success && m.result) done(resolve, m.result);
          else done(reject, new Error(m.error?.message || 'Home Assistant would not make a key'));
        }
      });
      ws.on('error', (e) => { clearTimeout(timer); done(reject, e); });
    }, reject);
  });
}

/**
 * One step of signing in. { username, password } starts it; { flow_id, code } answers a second
 * step. -> { ok, connected, need: 'code'|'login', flow_id, error }. Never throws.
 */
export async function signIn({ username, password, flow_id, code } = {}) {
  try {
    let base, step;
    if (flow_id && flows.has(flow_id)) {
      base = flows.get(flow_id).base;
      const r = await post(`${base}/auth/login_flow/${encodeURIComponent(flow_id)}`, code ? { code: String(code), client_id: CLIENT_ID } : { username, password, client_id: CLIENT_ID });
      step = readFlow(r.body);
    } else {
      base = await findHa();
      if (!base) return { ok: false, error: 'ΠAN could not find Home Assistant on your hub.' };
      const start = await post(`${base}/auth/login_flow`, { client_id: CLIENT_ID, handler: ['homeassistant', null], redirect_uri: REDIRECT });
      const s = readFlow(start.body);
      if (!s.flow_id) return { ok: false, error: `Starting: ${s.error || 'Home Assistant would not start a sign in.'} (${start.status})` };
      const r = await post(`${base}/auth/login_flow/${encodeURIComponent(s.flow_id)}`, { username, password, client_id: CLIENT_ID });
      step = readFlow(r.body);
    }
    for (const [k, v] of flows) if (Date.now() - v.at > 10 * 60_000) flows.delete(k);
    if (step.flow_id) flows.set(step.flow_id, { base, at: Date.now() });
    if (!step.code) return { ok: !step.error, connected: false, need: step.need, flow_id: step.flow_id, error: step.error };
    if (step.flow_id) flows.delete(step.flow_id);

    const tok = await post(`${base}/auth/token`, { grant_type: 'authorization_code', code: step.code, client_id: CLIENT_ID }, { form: true });
    const access = tok.body?.access_token;
    if (!access) return { ok: false, error: 'Home Assistant took the sign in but gave no key.' };
    const key = await longLivedKey(base, access);
    // The short sign in is not needed any more.
    if (tok.body?.refresh_token) post(`${base}/auth/revoke`, { token: tok.body.refresh_token }, { form: true }).catch(() => {});
    setHaConfig({ url: base, token: key, enabled: true });
    stopHaEventStream();
    await startHaEventStream();
    console.log(`[HA] connected at ${base} with a key of ΠAN's own`);
    return { ok: true, connected: true };
  } catch (e) {
    return { ok: false, error: `ΠAN could not finish: ${e.message}` };
  }
}

/** Whether ΠAN has a key and where HA is. */
export async function connectState() {
  const s = haStatus();
  return { ...s, has_key: !!getSecret('hass_token'), found: s.configured ? s.url : await findHa() };
}

// The voice model says what he wants, in shadow (board 1192, round 35). Syrinx r35 learned a second
// field, {"to": "pan", "want": "<label>", ...}, so one model step could pick the handler instead of
// the regex gates (DESIGN: F:/pan-finetune/r35/DESIGN.md). Before it decides anything live, it only
// watches: after each of his turns, once he has gone quiet, r35 reads the same kind of prompt the
// voice reader reads and says who the line was for and what he wanted. That is logged beside what
// the hub really did (the turn's path), as a voice-timing row {stage: 'want_shadow'}. Nothing here
// changes a reply.
//
// It runs on its own small llama-server (port voice_want_port, default 7794, 4 threads), started
// on the first shadow turn, so the live reader on :7786 keeps its cache and its cores. A new turn
// stops a shadow read at once (it is queued again), so the live turn never waits on it.
//
// Settings: voice_want = 'off' (default) | 'shadow'. voice_want_model = the path of the r35 .gguf.
// Bench turns are left out: they are not his.

import { get } from './db.js';
import { recordTiming, turnTimings } from './voice-timing.js';
import { spawn } from 'child_process';
import { existsSync, openSync } from 'fs';
import { join, dirname } from 'path';
import { getDataDir } from './platform.js';

export const WANT_LABELS = ['answer', 'look', 'search', 'mute', 'timer', 'alarm', 'reminder', 'music', 'volume',
  'flashlight', 'open_app', 'settings', 'call', 'text', 'navigate', 'scroll', 'projects', 'none'];

const OPEN = '<|startoftext|><|im_start|>user\n';
const CLOSE = '<|im_end|>\n<|im_start|>assistant\n<think></think>';
const TO = '{"to": "';
let QUIET_MS = 6000;
const MAX_QUEUE = 20;

function setting(key) {
  try {
    const raw = String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value ?? '').trim();
    try { const j = JSON.parse(raw); if (typeof j === 'string' || typeof j === 'number') return String(j).trim(); } catch {}
    return raw.replace(/^"|"$/g, '').trim();
  } catch { return ''; }
}
export const wantMode = () => (setting('voice_want').toLowerCase() === 'shadow' ? 'shadow' : 'off');
export const wantPort = () => Number(setting('voice_want_port')) || 7794;
const port = wantPort;

/** The label from what the model wrote after `"want": "` (the first word, stopped at the quote). */
export function labelOf(text) {
  const w = String(text || '').split('"')[0].trim().toLowerCase();
  return WANT_LABELS.includes(w) ? w : (w ? `other:${w.slice(0, 20)}` : 'empty');
}

/** The odds of the label's first token, from llama-server's n_probs answer. */
export function firstTokenOdds(body) {
  const first = body?.completion_probabilities?.[0];
  if (!first) return null;
  const top = first.top_logprobs || [];
  const hit = top.find((t) => t.token === first.token) || top[0];
  return hit ? Math.round(Math.exp(hit.logprob) * 1000) / 1000 : null;
}

// ── The shadow server ────────────────────────────────────────────────────────
let _launchedAt = 0;
async function up(base) {
  try { return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}
async function ensureServer() {
  const base = `http://127.0.0.1:${port()}`;
  if (await up(base)) return base;
  if (Date.now() - _launchedAt < 120_000) return null;   // starting, or failed: once in 2 min
  _launchedAt = Date.now();
  const file = setting('voice_want_model');
  if (!/\.gguf$/i.test(file) || !existsSync(file)) { console.warn('[want-shadow] voice_want_model is not a .gguf on this machine'); return null; }
  // The same llama-server the voice reader uses (steward.js modelServerExe); steward is loaded already.
  let exe;
  try { exe = (await import('./steward.js')).modelServerExe(); } catch (e) { console.warn('[want-shadow] no model server:', e.message); return null; }
  let log = 'ignore';
  try { log = openSync(join(dirname(getDataDir()), 'logs', 'want-shadow.log'), 'a'); } catch {}
  spawn(exe, ['--model', file, '--port', String(port()), '--host', '127.0.0.1', '-c', '4096', '-t', '4', '-ngl', '0', '-np', '1',
    '--swa-full', '--cache-ram', '128', '--no-webui', '-lv', '1'], { detached: true, stdio: ['ignore', log, log], windowsHide: true }).unref();
  console.log(`[want-shadow] started r35 on :${port()}`);
  return null;   // this turn is queued again; the server loads in the meantime
}

// ── The queue ────────────────────────────────────────────────────────────────
const queue = [];
let _lastTurnAt = 0;
let _running = null;   // AbortController of the read in flight
let _timer = null;

/** A turn started: a shadow read in flight stops (it goes back in the queue). */
export function wantTurnStarted(now = Date.now()) {
  _lastTurnAt = now;
  if (_running) { try { _running.abort(); } catch {} }
}

/**
 * Queue one turn for the shadow. `prompt` is the turn as the voice reader would read it, up to
 * and including his line and its closing quote. Called at the start of routeStream.
 */
export function shadowWant({ turn, device, prompt, text }) {
  if (wantMode() !== 'shadow' || !turn || !prompt || /-bench$/.test(String(device || ''))) return false;
  queue.push({ turn, device, prompt, text: String(text || '').slice(0, 200), at: Date.now() });
  if (queue.length > MAX_QUEUE) queue.shift();
  schedule();
  return true;
}

function schedule(ms = QUIET_MS) {
  if (_timer) return;
  _timer = setTimeout(() => { _timer = null; drain().catch(() => {}); }, ms);
  _timer.unref?.();
}

async function post(base, body, signal) {
  const r = await fetch(`${base}/completion`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(`shadow server ${r.status}`);
  return r.json();
}

async function drain() {
  while (queue.length) {
    const wait = QUIET_MS - (Date.now() - _lastTurnAt);
    if (wait > 0) return schedule(wait + 50);
    const base = await ensureServer();
    if (!base) return schedule(30_000);
    const job = queue[0];
    const ac = new AbortController();
    _running = ac;
    const t0 = Date.now();
    try {
      const chat = OPEN + job.prompt + CLOSE;
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(60_000)]);
      const who = await post(base, { prompt: chat + TO, n_predict: 1, n_probs: 8, cache_prompt: true, temperature: 0 }, signal);
      const odds = who.completion_probabilities?.[0]?.top_logprobs || [];
      const pPan = Math.round(Math.exp(odds.find((t) => t.token === 'pan')?.logprob ?? -Infinity) * 1000) / 1000;
      const to = String(who.content || '').trim() || 'empty';
      let want = 'none', pWant = null;
      if (to === 'pan') {
        const w = await post(base, { prompt: `${chat}${TO}pan", "want": "`, n_predict: 4, n_probs: 8, stop: ['"'], cache_prompt: true, temperature: 0 }, signal);
        want = labelOf(w.content);
        pWant = firstTokenOdds(w);
      }
      queue.shift();
      const live = turnTimings(job.turn)?.path || 'reply';
      _last = { turn: job.turn, device: job.device, stage: 'want_shadow', to, p_pan: pPan, want, p_want: pWant, live_path: live,
        ms: Date.now() - t0, read: who.timings?.prompt_n, waited_s: Math.round((t0 - job.at) / 1000) };
      recordTiming(_last);
    } catch (e) {
      if (ac.signal.aborted) continue;   // a turn started: back to the top, it waits for quiet again
      queue.shift();
      console.warn(`[want-shadow] ${e.message}`);
    } finally {
      if (_running === ac) _running = null;
    }
  }
}

let _last = null;
export function _wantQueue() { return queue; }
export function _lastShadow() { return _last; }
export function _setQuietMs(ms) { QUIET_MS = ms; }

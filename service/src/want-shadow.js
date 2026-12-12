// The voice model says what he wants, in shadow (board 1192, round 35). Syrinx r35 learned a second
// field, {"to": "pan", "want": "<label>", ...}, so one model step could pick the handler instead of
// the regex gates (DESIGN: <finetune>/r35/DESIGN.md). Before it decides anything live, it only
// watches: after each of his turns, once he has gone quiet, r35 reads the same kind of prompt the
// voice reader reads and says who the line was for and what he wanted. That is logged beside what
// the hub really did (the turn's path), as a voice-timing row {stage: 'want_shadow'}. Nothing here
// changes a reply.
//
// It runs on its own small llama-server (port voice_want_port, default 7794, 4 threads), started
// on the first shadow turn, so the live reader on :7786 keeps its cache and its cores. A new turn
// stops a shadow read at once (it is queued again), so the live turn never waits on it.
//
// Settings: voice_want = 'off' (default) | 'shadow' | 'bench' ('all' is read as 'bench' until it is
// wired). voice_want_model = the path of the r35 .gguf. Bench turns are left out of the shadow: they
// are not his.
//
// Bench mode (voice_want = 'bench'): his own turns stay in the shadow as above. A bench turn (device
// id ending in "-bench") asks r35 at once, before the gates, and waits for it (benchWant, up to 30 s:
// bench turns arrive cold). When the label is sure (p_want at or above voice_want_bar, default 0.7)
// router.js lets it pick the path instead of the regex gates, and r35 writes the reply too (from the
// same server, handed its own label: voice-reader.js readerStream base/want). Each decision is a
// voice-timing row {stage: 'want', want, p_want, acted, gate}, gate being the regex gate that would
// have fired.

import { get } from './db.js';
import { recordTiming, turnTimings } from './voice-timing.js';
import { spawn } from 'child_process';
import { existsSync, openSync } from 'fs';
import { join, dirname } from 'path';
import { getDataDir } from './platform.js';
import { shadowSilence, useShadow, useLiveRead } from './turn-check.js';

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
export function wantMode() {
  const m = setting('voice_want').toLowerCase();
  return m === 'shadow' || m === 'bench' || m === 'all' ? m : 'off';
}
// The turn check waits for this shadow's p_pan before it calls a quiet turn a silence (board 1334).
useShadow(() => wantMode() !== 'off');

// Board 1334, log only (the owner's pick Dec 11): the moment a turn ends quiet for no reason that means
// ΠAN was right to be quiet, the same reader reads it at once with LIVE_MS to answer, instead of after
// QUIET_MS. One row {stage: 'want_live', p_pan, ms, reason}: whether a reading in time would have been
// sure enough to break the silence. The shadow still reads the turn later as before. Nothing is said.
const LIVE_MS = 2500;
export async function liveQuietRead(turn, reason = null) {
  const job = queue.find((j) => j.turn === turn);
  if (!job) return null;
  const t0 = Date.now();
  let row;
  try {
    const signal = AbortSignal.timeout(LIVE_MS);
    const base = await serverUp(signal);
    if (!base) throw new Error('no want server');
    const { to, pPan, want, pWant } = await readWant(base, job.prompt, signal);
    row = { turn, device: job.device, stage: 'want_live', to, p_pan: pPan, want, p_want: pWant, reason, ms: Date.now() - t0 };
  } catch (e) {
    row = { turn, device: job.device, stage: 'want_live', reason, ms: Date.now() - t0, error: e?.name === 'TimeoutError' ? 'deadline' : String(e?.message || e).slice(0, 80) };
  }
  try { recordTiming(row); } catch {}
  console.log(`[want-live] quiet turn: ${row.error ? `no read (${row.error})` : `to=${row.to} p_pan=${row.p_pan}`} in ${row.ms} ms (${reason || 'no reason'})`);
  return row;
}
useLiveRead((turn, reason) => { if (wantMode() !== 'off') liveQuietRead(turn, reason).catch(() => {}); });
export const wantPort = () => Number(setting('voice_want_port')) || 7794;
const port = wantPort;
/** How sure a label must be to pick the path (voice_want_bar, default 0.7, DESIGN.md). */
export function wantBar() {
  const n = Number(setting('voice_want_bar'));
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : 0.7;
}
/** The label may pick the path on this turn: bench mode, and a bench device. Never his own turns. */
export function wantActsOn(device) {
  const m = wantMode();
  return (m === 'bench' || m === 'all') && /-bench$/.test(String(device || ''));
}
/** The r35 server as a reply model: "reader:<file name>" and its address (voice-reader.js base). */
export function wantReader() {
  const file = setting('voice_want_model');
  const name = (file.split(/[\\/]/).pop() || '').replace(/\.gguf$/i, '') || 'want-r35';
  return { model: `reader:${name}`, base: `http://127.0.0.1:${port()}` };
}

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

// The model file is on this machine (else there is nothing to start).
function modelOk() {
  const file = setting('voice_want_model');
  return /\.gguf$/i.test(file) && existsSync(file);
}

// Up, or started and waited for while the signal lasts; null when it cannot be (no model file).
async function serverUp(signal) {
  const base = `http://127.0.0.1:${port()}`;
  while (!signal.aborted) {
    if (await up(base)) return base;
    if (!modelOk()) return null;
    await ensureServer();
    await new Promise((r) => setTimeout(r, 500));
  }
  throw signal.reason;
}

/** Who the line is for and what he wants: { to, pPan, want, pWant, read } (one server, two short reads). */
async function readWant(base, prompt, signal) {
  const chat = OPEN + prompt + CLOSE;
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
  return { to, pPan, want, pWant, read: who.timings?.prompt_n };
}

/**
 * Bench mode: r35's decision for one bench turn, waited for (deadlineMs). { to, pPan, want, pWant,
 * sure, ms } or, when it could not be had, sure false with error ('deadline', 'no want server', ...).
 * gate: the regex gate that would fire on the line, for the row. Logs {stage: 'want'}.
 */
export async function benchWant({ turn, device, prompt, gate = null, deadlineMs = 30_000, signal = null } = {}) {
  const t0 = Date.now();
  const bar = wantBar();
  let out;
  try {
    const limit = AbortSignal.any([AbortSignal.timeout(deadlineMs), signal].filter(Boolean));
    const base = await serverUp(limit);
    if (!base) throw new Error('no want server');
    const r = await readWant(base, prompt, limit);
    out = { ...r, sure: r.to === 'pan' && WANT_LABELS.includes(r.want) && r.pWant != null && r.pWant >= bar };
  } catch (e) {
    out = { to: null, pPan: null, want: null, pWant: null, sure: false, error: e?.name === 'TimeoutError' ? 'deadline' : String(e?.message || e).slice(0, 80) };
  }
  out.ms = Date.now() - t0;
  _lastBench = { turn, device, stage: 'want', to: out.to, p_pan: out.pPan, want: out.want, p_want: out.pWant, bar, acted: out.sure,
    gate: gate || 'none', ms: out.ms, read: out.read, ...(out.error ? { error: out.error } : {}) };
  try { recordTiming(_lastBench); } catch {}
  if (out.error) console.warn(`[want-bench] no decision (${out.error}): the gates decide`);
  else console.log(`[want-bench] to=${out.to} want=${out.want} p=${out.pWant} ${out.sure ? 'sure: the label picks the path' : 'not sure: the gates decide'} (gate ${gate || 'none'}, ${out.ms} ms)`);
  return out;
}

// ── The queue ────────────────────────────────────────────────────────────────
const queue = [];
let _lastTurnAt = 0;
let _running = null;   // AbortController of the read in flight
let _timer = null;

const _inFlight = new Map();   // turns still being answered: token -> started at
const IN_FLIGHT_MAX_MS = 90_000; // a turn whose end never came stops counting after this

/** A turn started: a shadow read in flight stops (it goes back in the queue). Returns its token. */
export function wantTurnStarted(now = Date.now()) {
  _lastTurnAt = now;
  if (_running) { try { _running.abort(); } catch {} }
  const tok = Symbol('turn');
  _inFlight.set(tok, now);
  return tok;
}

/** The turn's reply is done: the quiet wait counts from here. */
export function wantTurnEnded(tok, now = Date.now()) {
  if (tok) _inFlight.delete(tok);
  _lastTurnAt = Math.max(_lastTurnAt, now);
}

function turnsInFlight(now = Date.now()) {
  for (const [tok, at] of _inFlight) if (now - at > IN_FLIGHT_MAX_MS) _inFlight.delete(tok);
  return _inFlight.size;
}

/**
 * Queue one turn for the shadow. `prompt` is the turn as the voice reader would read it, up to
 * and including his line and its closing quote. Called at the start of routeStream.
 */
export function shadowWant({ turn, device, prompt, text }) {
  if (wantMode() === 'off' || !turn || !prompt || /-bench$/.test(String(device || ''))) return false;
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
    if (turnsInFlight()) return schedule(1000);   // never beside a reply being made
    const wait = QUIET_MS - (Date.now() - _lastTurnAt);
    if (wait > 0) return schedule(wait + 50);
    const base = await ensureServer();
    if (!base) return schedule(30_000);
    const job = queue[0];
    const ac = new AbortController();
    _running = ac;
    const t0 = Date.now();
    try {
      const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(60_000)]);
      const { to, pPan, want, pWant, read } = await readWant(base, job.prompt, signal);
      queue.shift();
      const live = turnTimings(job.turn)?.path || 'reply';
      _last = { turn: job.turn, device: job.device, stage: 'want_shadow', to, p_pan: pPan, want, p_want: pWant, live_path: live,
        ms: Date.now() - t0, read, waited_s: Math.round((t0 - job.at) / 1000) };
      recordTiming(_last);
      shadowSilence(job.turn, pPan);   // board 1334: silence on a line for ΠAN, by meaning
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
let _lastBench = null;
export function _wantQueue() { return queue; }
export function _lastShadow() { return _last; }
export function _lastBenchWant() { return _lastBench; }
export function _setQuietMs(ms) { QUIET_MS = ms; }

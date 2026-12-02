// One live model call at a time on the hub's cores (car drive, Dec 2).
//
// The voice reader (:7786) and the hub model (:7788) each use all eight cores. When a second turn's
// read ran while the first turn's answer was being written, both slowed: the answer's read fell from
// about 380 to 84 tokens a second and a 1.5 s answer took 3.8 s (lane bench on the hub, made-up text:
// answer alone 1.5 s, check alone 1.4 s, both at once 3.8 s and 2.4 s; queued 1.6 s and done at about
// 3.0 s; cores split 4 and 4 made every first word slower, 2.0 s against 1.4 s).
//
// So a model call waits while a call of ANOTHER turn is running, oldest first. Calls of the same turn
// never wait on each other (a turn cannot wait on itself), and nothing here looks at what was said.
// Work outside any turn (keep warm reads) waits while any turn's call runs and holds nothing.
// The longest wait is the setting voice_lane_wait_ms (default 4000; 0 turns the lane off): after it
// the call runs anyway, so a stuck holder can never stop a turn.
import { get } from './db.js';
import { turnOf } from './bench-context.js';

const DEFAULT_WAIT_MS = 4000;
const STALE_MS = 60_000;      // a holder this old (a stream nobody closed) is not waited for
const holders = new Map();    // id -> { turn, at }
const waiting = [];           // { id, turn } of live calls waiting, oldest first
let seq = 0;
let _waitMs = null;

function laneWaitMs() {
  if (_waitMs != null) return _waitMs;
  try {
    const raw = String(get('SELECT value FROM settings WHERE key = :k', { ':k': 'voice_lane_wait_ms' })?.value ?? '').replace(/"/g, '').trim();
    if (raw !== '' && Number.isFinite(Number(raw))) return Math.max(0, Number(raw));
  } catch {}
  return DEFAULT_WAIT_MS;
}

function busyFor(turn, now = Date.now()) {
  for (const [id, h] of holders) {
    if (now - h.at > STALE_MS) { holders.delete(id); continue; }
    if (turn == null || h.turn !== turn) return true;
  }
  return false;
}

/**
 * Waits for the lane, then holds it. Returns { release, waitedMs }; call release() when the call
 * (or its stream) is done. Outside a turn the call waits but holds nothing.
 */
export async function enterLane(signal, { pollMs = 20 } = {}) {
  const maxMs = laneWaitMs();
  const turn = turnOf()?.turn ?? null;
  const start = Date.now();
  const id = ++seq;
  if (maxMs > 0) {
    if (turn != null) waiting.push({ id, turn });
    // Oldest waiting turn first, so two waiting turns do not both start when the lane frees.
    const otherTurnAhead = () => {
      for (const w of waiting) { if (w.id === id) return false; if (w.turn !== turn) return true; }
      return false;
    };
    try {
      while (Date.now() - start < maxMs && !signal?.aborted && (busyFor(turn) || (turn != null && otherTurnAhead()))) {
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } finally { const i = waiting.findIndex((w) => w.id === id); if (i >= 0) waiting.splice(i, 1); }
  }
  if (turn != null) holders.set(id, { turn, at: Date.now() });
  let done = false;
  return { waitedMs: Date.now() - start, release: () => { if (!done) { done = true; holders.delete(id); } } };
}

/** Wraps a model stream so it holds the lane until the stream ends (or its consumer stops). */
export async function* inLane(makeStream, signal) {
  const lane = await enterLane(signal);
  try { yield* makeStream(lane.waitedMs); } finally { lane.release(); }
}

// Tests only.
export function _laneHolders() { return holders; }
export function _setLaneWaitMs(ms) { _waitMs = ms; }

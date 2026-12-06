// turn-watch.js — every model call that runs while he is talking, written down (board 1179).
//
// The owner, Dec 1, after an 18 s turn in the car: "What background is working during use times in
// the first place, shouldn't that always show in the logs so we can see if it is even supposed to
// be running then". Before this, voice-timing only had calls made inside a turn (noteReads), so a
// job that slowed a turn from outside it left no trace.
//
// api.js marks each turn's start and end here. llm.js logUsage (every model call ends there, with
// its start time) asks noteModelCall to write a row when the call overlapped a turn:
//   stage 'background': a call from outside any turn (a steward, consolidation, a watcher...)
//   stage 'side_call':  a call inside a turn that is not the turn's own answer (caller != router)
// Each row names the caller, the model, how long it ran and how much of it overlapped the turn.

import { recordTiming } from './voice-timing.js';
import { turnOf } from './bench-context.js';
import { noteAnswer, answeredBy } from './turn-parts.js';

// Calls inside a turn whose words ARE the reply he hears, though they are not the router's own
// call: holding the floor while he thinks, and the cloud's answer to a plain question. Without
// this the reply's label read "Hub: no model" though Claude had answered (the owner, Dec 6).
const ANSWERING = new Set(['router-floor-hold', 'router-world-cloud']);

const AFTER_TURN_MS = 3000;   // the speaker is still going and the next line may come: counted as the turn
const turns = [];             // { turn, device, bench, start, end }

export function turnBegan(turn, device = null, bench = false, now = Date.now()) {
  turns.push({ turn, device, bench: !!bench, start: now, end: null });
  if (turns.length > 100) turns.shift();
}

export function turnEnded(turn, now = Date.now()) {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].turn === turn && turns[i].end == null) { turns[i].end = now; return; }
}

/** Turns that overlap [start, end], each with how many ms of the call fell inside it. */
export function turnsDuring(start, end = Date.now()) {
  const out = [];
  for (const t of turns) {
    const tEnd = (t.end ?? end) + AFTER_TURN_MS;
    const overlap = Math.min(end, tEnd) - Math.max(start, t.start);
    if (overlap > 0) out.push({ ...t, overlap_ms: overlap });
  }
  return out;
}

/** Called once per finished model call. Writes a row for each turn the call overlapped. */
export function noteModelCall({ caller, model, started_at, input_tokens = 0, output_tokens = 0, now = Date.now() } = {}) {
  try {
    if (typeof started_at !== 'number') return [];
    const own = turnOf();
    if (own && caller === 'router') return [];   // the turn's own answer: already in its rows
    if (own && ANSWERING.has(caller) && model && !answeredBy(own.turn)) noteAnswer(own.turn, model);
    const hits = own
      ? turnsDuring(started_at, now).filter((t) => t.turn === own.turn)
      : turnsDuring(started_at, now);
    const rows = [];
    for (const t of hits.length ? hits : (own ? [{ turn: own.turn, device: own.device, overlap_ms: now - started_at }] : [])) {
      const row = {
        turn: t.turn, device: t.device || own?.device || null, stage: own ? 'side_call' : 'background',
        caller: caller || 'unknown', call_model: model || null, ms: now - started_at, overlap_ms: Math.round(t.overlap_ms),
        fresh: input_tokens || undefined, wrote: output_tokens || undefined,
        ...(t.bench ? { bench: true } : {}),
      };
      rows.push(row);
      recordTiming(row);
    }
    return rows;
  } catch { return []; }
}

export function _resetTurnWatch() { turns.length = 0; }

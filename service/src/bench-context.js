// Conversation benchmark isolation (evals/voicebench).
//
// The benchmark drives the real voice loop: the phone plays recorded speech into
// its own microphone path and the hub answers it like any other turn. Without
// this, every test line would become one of his memories, his thoughts and his
// intuition signals. A /query/stream request carrying bench:true runs inside
// benchContext, and the writers that would persist it check isBench() first.
import { AsyncLocalStorage } from 'node:async_hooks';

export const benchContext = new AsyncLocalStorage();

export function isBench() {
  return benchContext.getStore()?.bench === true;
}

// Every voice turn runs in this context too, with its id (routes/api.js), so a model call deep
// inside the turn can log what it read against that turn (voice-timing.js noteReads, board 1171).
/** The voice turn this code runs for, { turn, device }, or null outside a turn. */
export function turnOf() {
  const s = benchContext.getStore();
  return s?.turn ? { turn: s.turn, device: s.device || null } : null;
}

// "One moment" while a slow model answers (board 1151, the owner Nov 29). On his real turns of the
// week before, the bigger model's road (path world) took 5.2 s to its first words at the middle and
// 12.2 s at p90, all 21 of them over 2.5 s; the phone's first sound came 4.4 s after he stopped at
// the middle, 10.8 s at p90. Silence that long reads as "it did not hear me".
//
// So the hub says a short line the moment it hands a turn to a slow road (the bigger model, the
// smart model, a live data prompt, the cloud fallback), never on a timer: the phone's own spoken
// filler was dropped in 2026 because a timer fired just as the answer landed and played in full.
// Only when the line is clearly for ΠAN (its name, the assistant button, or the voice model's odds
// of 0.95 and up): said to room talk that then gets no answer, it would be worse than silence.
// Not while interpreting, not in a call, not on a line in another language.

// Off by default since Dec 4 2026 (the owner, in the car, found it annoying).
// By then his Claude answered in 2 to 4 s, and on a slow voice (the car's, 2.3 times
// slower than it plays) the line held the real answer back. Setting voice_one_moment 'on' brings it back.

import { callsPan } from './quiet-gate.js';
import { get } from './db.js';

/** Whether the line is on (setting voice_one_moment 'on'; off otherwise). */
export function momentOn() {
  try { return String(get("SELECT value FROM settings WHERE key = 'voice_one_moment'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase() === 'on'; } catch { return false; }
}

// The roads that take seconds (router.js voiceStream notePath).
export const SLOW_PATHS = new Set(['world', 'think', 'self', 'kind', 'told_rule', 'tool', 'search', 'cloud_fallback', 'full', 'stakes']);
const LINES = ['One moment.', 'Let me think.', 'Give me a second.'];

/** The short line to say now, or null. */
export function momentLine(path, { text = '', panName = '', addressedNow = false, pPan, lang = null, said = false, n = 0 } = {}) {
  if (said || !SLOW_PATHS.has(path)) return null;
  if (lang && !/^en/i.test(String(lang))) return null;
  const clear = addressedNow || callsPan(text, panName) || (typeof pPan === 'number' && pPan >= 0.95);
  if (!clear) return null;
  return LINES[Math.abs(n) % LINES.length];
}

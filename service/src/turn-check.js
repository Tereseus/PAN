// turn-check.js — every real turn checks itself and writes a flag when it went wrong (board 1185).
//
// The owner, Dec 1, after a bad car drive that nothing flagged: the day's failures were only seen
// because he complained. These checks are code, not a model, so they cost nothing and never drift:
//   empty_reply  an answer that says nothing ("Maybe.", "I'm sorry.", "That's a problem.")
//   no_reply     a line that called ΠAN by name or asked it something got silence
//   slow         more than SLOW_MS to the first words leaving the hub
//   mute_missed  he asked ΠAN to mute and the reply did not mute
//   gps_excuse   "I can't tell without your GPS" while the hub knows where his phone was
// Each flag is a voice-timing row, stage 'flag', on that turn (reads-summary and the hub page read them).

import { recordTiming } from './voice-timing.js';
import { asksToMute } from './mute-ask.js';
import { lastPlace } from './intuition/place.js';

export const SLOW_MS = 5000;
const EMPTY = /^(?:maybe|i'?m sorry|sorry|that'?s a problem|okay|ok|sure|got it|i see|hmm+|right|yeah|yes|no|i don'?t know|that'?s (?:true|right|fair)|interesting|good question)[.!]?$/i;
const NAMED = /\b(?:pan|pam|pann)\b/i;
const ASKED = /\?\s*$|^(?:who|what|when|where|why|how|which|is|are|did|do|does|should|can|could|will|would)\b/i;
const GPS_EXCUSE = /\b(?:without (?:your |a )?(?:gps|location)|(?:gps|location) (?:is )?(?:off|unavailable|turned off)|turn (?:on )?(?:your |the )?(?:gps|location))\b/i;
// Quiet on purpose: these reasons mean ΠAN was right to say nothing.
// backchannel: "cool", "yeah" right after ΠAN answered, when it had not asked him anything; it is for
// ΠAN but needs no answer (Dec 10: the first no_reply by meaning was a one word "Cool." at p_pan 0.96).
// still_talking and fragment_wait: the line is kept and answered with the rest of his thought on a
// later turn (Dec 10: the opening of a Discord ask flagged twice at p_pan 0.92 and 0.96, then answered).
const RIGHTLY_QUIET = new Set(['pan_own_voice', 'pan_echo', 'own_echo', 'short_noise', 'nothing_heard', 'other_voice', 'heard_elsewhere', 'muted', 'cancelled', 'music_playing', 'other_assistant', 'backchannel', 'still_talking', 'fragment_wait']);

/** The flags for one turn, as plain data (tested without a hub). */
export function flagsFor({ heard = '', result = null, firstMs = null, placeKnown = false, byMeaning = false } = {}) {
  const line = String(heard || '').trim();
  const reply = String(result?.response || '').trim();
  const out = [];
  if (!line) return out;
  if (reply && EMPTY.test(reply)) out.push({ flag: 'empty_reply', reply });
  // A camera turn has no words of its own: the phone takes the photo and the answer comes from it
  // (Dec 5: a camera ask answered from the photo was flagged as silence).
  // byMeaning: the want shadow judges it later by whether the line was for ΠAN (shadowSilence below,
  // board 1334); the question shape only when the shadow is off. It flagged lines to other people.
  if (!byMeaning && !reply && !result?.camera && (NAMED.test(line) || ASKED.test(line)) && !RIGHTLY_QUIET.has(String(result?.reason || '')) && result?.intent !== 'cancelled' && !result?.mute)
    out.push({ flag: 'no_reply', reason: result?.reason || result?.intent || null });
  if (Number.isFinite(firstMs) && firstMs > SLOW_MS) out.push({ flag: 'slow', first_ms: Math.round(firstMs) });
  if (asksToMute(line) && !result?.mute && result?.intent !== 'mute') out.push({ flag: 'mute_missed' });
  if (reply && GPS_EXCUSE.test(reply) && placeKnown) out.push({ flag: 'gps_excuse', reply: reply.slice(0, 120) });
  return out;
}

// Silence on a line that was for ΠAN, by meaning (board 1334): the want shadow reads each turn a few
// seconds later and gives p_pan, how surely the line was for ΠAN. A turn that got no reply, for no
// reason that means ΠAN was right to be quiet, is flagged when p_pan is at least SILENCE_P_PAN.
export const SILENCE_P_PAN = 0.9;
const quietTurns = new Map();   // turn -> { device, heard, reason, at }
// want-shadow.js says whether it is reading turns (no import back, so no import loop).
let shadowReads = () => false;
export function useShadow(fn) { shadowReads = typeof fn === 'function' ? fn : () => false; }
// A quick read of the same kind the moment a turn ends quiet (board 1334, the owner's pick Dec 11:
// log only for a week, then set the bar from his real lines). want-shadow.js sets it; it changes no reply.
let liveRead = () => {};
export function useLiveRead(fn) { liveRead = typeof fn === 'function' ? fn : () => {}; }
/** Pure: whether a quiet turn the shadow read is a silence to flag. */
export function silenceToFlag(quiet, pPan) {
  return !!quiet && Number.isFinite(pPan) && pPan >= SILENCE_P_PAN;
}
/** The want shadow's read of a turn (want-shadow.js): writes no_reply when it was for ΠAN and got none. */
export function shadowSilence(turn, pPan) {
  try {
    const q = quietTurns.get(turn);
    quietTurns.delete(turn);
    if (!silenceToFlag(q, pPan)) return null;
    const row = { turn, device: q.device, stage: 'flag', flag: 'no_reply', reason: q.reason, p_pan: pPan, by: 'meaning' };
    recordTiming(row);
    console.log(`[turn-check] no_reply: p_pan ${pPan.toFixed(2)}, no reply (${q.reason || 'no reason'}): ${JSON.stringify(q.heard.slice(0, 60))}`);
    return row;
  } catch { return null; }
}

/** Writes the turn's flags. Never throws; bench turns are not checked (the benches score them). */
export function checkTurn({ turn, device, bench = false, heard, result, firstMs }) {
  if (bench) return [];
  try {
    let placeKnown = false;
    try { placeKnown = !!lastPlace(3 * 60 * 60_000); } catch {}
    const byMeaning = !!shadowReads();
    const flags = flagsFor({ heard, result, firstMs, placeKnown, byMeaning });
    // A quiet turn waits for the shadow's p_pan (shadowSilence); kept 10 minutes at most.
    const reply = String(result?.response || '').trim();
    if (byMeaning && String(heard || '').trim() && !reply && !result?.camera && !RIGHTLY_QUIET.has(String(result?.reason || '')) && result?.intent !== 'cancelled' && !result?.mute) {
      const now = Date.now();
      for (const [k, v] of quietTurns) if (now - v.at > 600_000) quietTurns.delete(k);
      quietTurns.set(turn, { device, heard: String(heard), reason: result?.reason || result?.intent || null, at: now });
      try { liveRead(turn, result?.reason || result?.intent || null); } catch {}
    }
    for (const f of flags) recordTiming({ turn, device, stage: 'flag', ...f, heard: String(heard || '').slice(0, 120) });
    if (flags.length) console.log(`[turn-check] ${turn}: ${flags.map((f) => f.flag).join(', ')}`);
    return flags;
  } catch { return []; }
}

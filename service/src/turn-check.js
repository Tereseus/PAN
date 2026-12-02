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
const RIGHTLY_QUIET = new Set(['pan_own_voice', 'pan_echo', 'own_echo', 'short_noise', 'nothing_heard', 'other_voice', 'heard_elsewhere', 'muted', 'cancelled', 'music_playing', 'other_assistant']);

/** The flags for one turn, as plain data (tested without a hub). */
export function flagsFor({ heard = '', result = null, firstMs = null, placeKnown = false } = {}) {
  const line = String(heard || '').trim();
  const reply = String(result?.response || '').trim();
  const out = [];
  if (!line) return out;
  if (reply && EMPTY.test(reply)) out.push({ flag: 'empty_reply', reply });
  if (!reply && (NAMED.test(line) || ASKED.test(line)) && !RIGHTLY_QUIET.has(String(result?.reason || '')) && result?.intent !== 'cancelled' && !result?.mute)
    out.push({ flag: 'no_reply', reason: result?.reason || result?.intent || null });
  if (Number.isFinite(firstMs) && firstMs > SLOW_MS) out.push({ flag: 'slow', first_ms: Math.round(firstMs) });
  if (asksToMute(line) && !result?.mute && result?.intent !== 'mute') out.push({ flag: 'mute_missed' });
  if (reply && GPS_EXCUSE.test(reply) && placeKnown) out.push({ flag: 'gps_excuse', reply: reply.slice(0, 120) });
  return out;
}

/** Writes the turn's flags. Never throws; bench turns are not checked (the benches score them). */
export function checkTurn({ turn, device, bench = false, heard, result, firstMs }) {
  if (bench) return [];
  try {
    let placeKnown = false;
    try { placeKnown = !!lastPlace(3 * 60 * 60_000); } catch {}
    const flags = flagsFor({ heard, result, firstMs, placeKnown });
    for (const f of flags) recordTiming({ turn, device, stage: 'flag', ...f, heard: String(heard || '').slice(0, 120) });
    if (flags.length) console.log(`[turn-check] ${turn}: ${flags.map((f) => f.flag).join(', ')}`);
    return flags;
  } catch { return []; }
}

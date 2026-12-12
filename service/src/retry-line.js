// "Try again" after a line that got no answer runs that line again (board 1270 report 203, Dec 11).
//
// Car, Dec 11: his question to the smart model was cancelled 12 s in (a scrap of road noise took its
// slot, turn-slots.js) and nothing answered. He said "Try again." and the voice model said "I'm here.";
// then "read that last question I said" and the smart model answered the question before it, because
// the lost line was never in the talk it reads. Here each device keeps its last line that ended with
// no answer (cancelled or failed, not dropped as noise), and a retry line within RETRY_MS asks it again.

export const RETRY_MS = 180_000;

const RETRY = new RegExp(
  '^(?:(?:ok(?:ay)?|no|yeah|yes|i mean|so|please|well)[, ]+)*' +
  '(?:try (?:that |it )?again|again|one more time|go ahead|' +
  'answer (?:that|it|me|the question|my question)(?: please)?|' +
  "(?:can(?:'?t| not| you)? )?(?:read|answer|hear|take) (?:that|the|my) (?:last )?question(?: (?:i|that i) (?:said|asked))?|" +
  "what about my question|you didn'?t answer(?: me| my question| that)?)" +
  '(?: please)?$', 'i');

/** Pure: is this line asking ΠAN to take the line before again? */
export function isRetry(text) {
  const t = String(text || '').toLowerCase().replace(/[.?!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !!t && RETRY.test(t);
}

const lost = new Map();   // device -> { text, at }

/** A turn ended: no answer (cancelled or failed) keeps its line; a real answer clears it. */
export function noteTurnEnd(device, { text, answered, lostLine }) {
  if (!device) return;
  if (answered) lost.delete(device);
  else if (lostLine && String(text || '').trim()) lost.set(device, { text: String(text).trim(), at: Date.now() });
}

/** The line to ask instead of a retry line, or null. Used once. */
export function retryLine(device, text, now = Date.now()) {
  const l = lost.get(device);
  if (!l || now - l.at > RETRY_MS || !isRetry(text)) return null;
  lost.delete(device);
  return l.text;
}

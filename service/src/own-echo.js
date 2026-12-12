// own-echo.js: a line that is ΠAN's own reply coming back through a car's speaker, told by when
// its sound was and by the hub's own record of what ΠAN just said (board 1311, car, Dec 7).
//
// On the car unit ΠAN's voice comes back through the cabin's speakers into the unit's own mic. The
// checks before this all missed it there:
// - the clean voice print (voice-id.js PAN_SELF 0.35): through the car's speaker the echo scores 0.0
//   to 0.38, the same range as his own lines there;
// - the device's echo print (voice-id.js echoLikeness): it learns only from lines own-tail already
//   called pure echo, and own-tail wants the exact words back, so on the car it held 1 line of the 5
//   it needs and never ran; the gate is off besides;
// - own-tail.js: exact words only, two at least; the car's ear writes ΠAN's last word as another
//   word of about the same sound, one word long;
// - the app's stripEcho: the same, exact words or one inside the other.
// Worse, each echo it kept taught his own voice profile on that device (learnWearer), so the echo
// started to score as him (0.63 on one of them).
//
// Two plain facts the hub has without reading any meaning:
// 1. When the line's sound began, against when ΠAN stopped on that device (began_ms, the same number
//    own-tail uses: since_pan_ms minus the sound's length). A short scrap whose sound began while ΠAN
//    was still talking, and well before it stopped, is ΠAN's own voice: the app already drops every
//    line said while ΠAN talks except a stop word, and lets these through only because the VAD
//    commits them after ΠAN has stopped.
// 2. What ΠAN said (own-tail noteSaid, the reply as it was sent to be spoken). A longer line that
//    began while ΠAN talked or just after, and sounds like ΠAN's last words (letters that sound alike,
//    compared as sound, never as meaning), is the reply coming back.
// A line that names ΠAN, or that is clearly his voice by a high score, is always kept. Nothing here
// reads what a line means.

export const ECHO_LEAD_MS = 300;      // began at least this long before ΠAN stopped: inside its voice
export const ECHO_AFTER_MS = 1500;    // own-tail's BEGAN_WITHIN_MS: the speaker's own tail
export const ECHO_SHORT_WORDS = 3;    // voice-id.js SHORT_WORDS: a scrap, by the phone's count
export const ECHO_HIS_SURE = 0.75;    // his voice this clearly: kept (car echo scored up to 0.63)
export const SOUND_ALIKE = 0.75;      // a longer line this close in sound to ΠAN's last words
const SOUND_MIN = 6;                  // under this many sound letters a match means nothing

const WORD = /[\p{L}\p{N}'’]+/gu;
const words = (s) => (String(s || '').toLowerCase().match(WORD) || []).map((w) => w.replace(/['’]/g, ''));

// Letters as sound: letters that sound alike become one, vowels and doubled letters go. A word and
// the car ear's version of it with one sound changed come out close; a clipped one-word echo often
// does not (that is why a scrap is told by its timing alone). Latin script only; any other script compares its letters as they are.
const SAME_SOUND = { c: 'k', q: 'k', g: 'k', z: 's', x: 's', v: 'f', d: 't', b: 'p', j: 's' };
export function soundOf(s) {
  let out = '';
  for (const ch of String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')) {
    if (!/[\p{L}\p{N}]/u.test(ch)) continue;
    const c = SAME_SOUND[ch] ?? ch;
    if ('aeiouywh'.includes(c)) continue;
    if (out.endsWith(c)) continue;
    out += c;
  }
  return out;
}

function edits(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1: how close the heard line sounds to any stretch of ΠAN's last words of about its length. */
export function soundAlike(heard, saidWords) {
  const h = words(heard);
  const said = (saidWords || []).slice(-16);
  if (!h.length || !said.length) return 0;
  const hs = soundOf(h.join(''));
  if (hs.length < SOUND_MIN) return 0;
  let best = 0;
  for (let n = Math.max(1, h.length - 1); n <= h.length + 1; n++) {
    for (let i = 0; i + n <= said.length; i++) {
      const ps = soundOf(said.slice(i, i + n).join(''));
      if (!ps.length) continue;
      const s = 1 - edits(hs, ps) / Math.max(hs.length, ps.length);
      if (s > best) best = s;
    }
  }
  return best;
}

/**
 * Is this line ΠAN's own voice coming back? Pure.
 * began_ms: when the line's sound began against ΠAN's stop (negative: while it talked), or
 * undefined when the device did not say. phoneWords: the phone's word count. his: voice ID's score
 * for him (or null). named: the line names ΠAN. heard: the line's words (phone's and hub's, any).
 * said: ΠAN's last words to this device (own-tail lastSaid), or null.
 * Returns { echo: false } or { echo: true, why, alike? }.
 */
export function ownEcho({ began_ms, phoneWords = 0, his = null, named = false, heard = [], said = null, answering = false } = {}) {
  if (named || !Number.isFinite(began_ms)) return { echo: false };
  if (Number.isFinite(his) && his >= ECHO_HIS_SURE) return { echo: false };
  if (began_ms <= -ECHO_LEAD_MS && phoneWords <= ECHO_SHORT_WORDS) return { echo: true, why: 'scrap inside ΠAN\'s voice' };
  // ΠAN asked him something and waits for his answer (a read-back): an answer shares the question's
  // words ("yes, you can send it" after "can I send it?"), so sounding alike says nothing (board 1311,
  // Dec 7: his yes was dropped as ΠAN's own words, 0.83 alike, his voice 0.67, ΠAN's voice 0.06).
  if (answering) return { echo: false };
  if (began_ms <= ECHO_AFTER_MS && said?.words?.length) {
    const alike = Math.max(0, ...[].concat(heard).filter(Boolean).map((t) => soundAlike(t, said.words)));
    if (alike >= SOUND_ALIKE) return { echo: true, why: 'sounds like ΠAN\'s last words', alike };
  }
  return { echo: false };
}

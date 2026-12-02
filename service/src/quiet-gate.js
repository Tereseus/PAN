// Stay quiet on noise, echo and "not sure" replies (board 1154, the owner Nov 29).
//
// Offline, on 1,004 of his judged turns: ΠAN spoke 309 times when the line was not for it. A
// narrow rule took 72 of those away for 3 real questions lost: stay quiet when
//   (the line is 2 words or fewer, or only filler, or an echo of ΠAN's own last line,
//    OR the reply would be the fault line or a "not sure" reply)
//   AND ΠAN's name is not in the line
//   AND the voice model's odds that the line is for ΠAN are under 0.95.
// The fault line ("Sorry, I ran into a problem") is never spoken when the line was not clearly for
// ΠAN (named, the assistant button, or odds of 0.95 and up), odds known or not.
//
// Live, the odds come from the voice reader (voice-reader.js probe). A turn answered by a path that
// never asked the reader has no odds: then only the fault rule applies (re-checked on the turns
// after app 0.4.106: 21 of 186 wrong acts gone, no real question lost).
//
// quietGate wraps the turn's events (routes/api.js /query/stream). On a turn the rule could touch,
// the reply's first sentence is held until it is clear it is not a "not sure" or fault line; a
// reply to a short or noisy line is held whole. A turn that names ΠAN passes untouched, and so does
// a turn that carries an action (a device action, the camera, a route): those are never dropped.

import { cleanName, callsOwnName } from './pan-name.js';

export const BAR = 0.95;
// A "not sure" reply is kept quiet only under lower odds (board 1154, Dec 2): at 0.95 the rule
// silenced a real question in the car Dec 1 ("are you sure they will work and fit", odds 0.825).
// Replayed on the 1,335 judged turns: under 0.8 it still takes 64 of the 72 wrong acts away, for 4
// real questions lost instead of 5 (scratchpad wab_1154.py).
export const NOT_SURE_BAR = 0.8;

const PAN_START = /^(?:hey|hi|hello|ok|okay|yo)[,\s]+(?:pan|pam|pa+h?n+d?)\b/i;
const PAN_END = /\b(?:pan|pam|pa+h?n+d?)[\s?.!]*$/i;
const PAN_HEAD = /^(?:pan|pam)\b/i;
const PAN_ABOUT = /^(?:pan|pam)(?:['’]s\b|\s+(?:is|was|isn't|wasn't|replies|replied|says|said|should|shouldn't|does|doesn't|did|didn't|has|hasn't|had|can't|cannot|could|couldn't|keeps|kept|answers|answered|needs|thinks|knows|will|won't|would|wouldn't|seems|seemed|gets|got|just|still|always|never|app|thread|project|dashboard|hub|phone|voice)\b)/i;
const PAN_ANYWHERE = /\b(?:hey|hi|hello|okay|ok|yo)[,\s]+(?:pan|pam)\b/i;

/** ΠAN is called by name in the line (or by this device's own name for it). */
export function callsPan(text, panName = '') {
  const t = String(text || '').trim();
  if (PAN_START.test(t) || PAN_END.test(t) || PAN_ANYWHERE.test(t)) return true;
  if (PAN_HEAD.test(t) && !PAN_ABOUT.test(t)) return true;
  const own = cleanName(panName);
  return !!own && callsOwnName(t, own);
}

export const FAULT = /^\W*(?:sorry,? i ran into a problem|something went wrong)/i;
export const NOT_SURE = /^\W*i'?m not sure\W*$|^\W*i don'?t know(?: that)?\W*$|you'?re talking about something|what are you (?:saying|talking|trying)|^\W*that'?s strange\W*$|not sure (?:what|who|which|how|if|i) (?:what|who|which|how|if|i)|didn'?t (?:quite )?(?:catch|get|hear|understand)|what do you mean|could you (?:repeat|say|clarify|rephrase)|can you (?:repeat|say that|clarify|rephrase)|say (?:that|it) again|i don'?t (?:understand|follow|know what you)|not following|come again|pardon|sorry,? what|i missed that|i'm not sure i|unclear|what are you referring|what was that|did you say something|didn'?t hear/i;
// A first sentence that may turn out to be a not sure reply once the rest is in ("I'm not sure.").
const MAYBE_NOT_SURE = /^\W*(?:i'?m not sure|i don'?t know|that'?s strange|sorry)\b/i;

const FILLER = new Set('uh um umm hmm hm mm mhm uh-huh yeah yep yes no nope ok okay oh ah eh so and the a i you it like right well huh what wow'.split(' '));
const WORD = /[\p{L}]+(?:'[\p{L}]+)?/gu;
const words = (s) => (String(s || '').match(WORD) || []).map((w) => w.toLowerCase());

function lastPanLine(history) {
  const lines = String(history || '').split('\n').filter((l) => /^PAN:/.test(l));
  return lines.length ? lines[lines.length - 1].slice(4).trim() : '';
}

/** Two words or fewer, or only filler words. */
export function noiseLine(text) {
  const w = words(text);
  return w.length <= 2 || w.every((x) => FILLER.has(x));
}

/** Most of the line's words are in ΠAN's own last line: its voice heard back through a speaker. */
export function echoLine(text, history) {
  const w = words(text);
  const prev = new Set(words(lastPanLine(history)));
  if (w.length < 2 || !prev.size) return false;
  const big = w.filter((x) => x.length > 2);
  const use = big.length ? big : w;
  return use.filter((x) => prev.has(x)).length / use.length >= 0.6;
}

/**
 * His own voice, moments after ΠAN spoke: a short line is his follow up ("and Saturday?"), not noise.
 * The addressed bench lost 32 of 90 follow ups in other languages to the 2 word rule without this
 * (Nov 29); on his own judged turns it costs 6 of the 67 noise removals. An echo of ΠAN's own words
 * is still caught by echoLine, whose voice ID often says his.
 */
export const FOLLOW_UP_MS = 20_000;
function followUp({ his = false, sincePanMs } = {}) {
  return his === true && Number.isFinite(sincePanMs) && sincePanMs < FOLLOW_UP_MS;
}

/** ΠAN's last line asked him something: a one word "yes" is his answer, not noise. */
function askedBack(history) {
  return /\?\s*$/.test(lastPanLine(history));
}

/**
 * Why this turn's reply is not spoken, or null to speak it. Pure: the test and the gate share it.
 * line: { text, history, panName, addressedNow }; reply: the done result; pPan: the reader's odds.
 */
export function quietReason({ text, history = '', panName = '', addressedNow = false, his = false, sincePanMs } = {}, result = {}, pPan) {
  const reply = String(result?.response || '').trim();
  if (!reply || reply.startsWith('[') || ['ambient', 'cancelled'].includes(result?.intent)) return null;
  if (addressedNow || callsPan(text, panName)) return null;
  if (carriesAction(result)) return null;
  const known = typeof pPan === 'number' && Number.isFinite(pPan);
  if (known && pPan >= BAR) return null;
  if (FAULT.test(reply)) return 'fault_unclear';
  if (!known) return null;
  if (NOT_SURE.test(reply) && pPan < NOT_SURE_BAR) return 'not_sure';
  if (echoLine(text, history) || (noiseLine(text) && !askedBack(history) && !followUp({ his, sincePanMs }))) return 'noise';
  return null;
}

function carriesAction(r = {}) {
  return !!((Array.isArray(r.actions) && r.actions.length) || r.camera || r.route || r.desktopAction || r.action || r.mute || r.listen_mode
    || (r.intent && !['query', 'chat', 'conversation', 'answer'].includes(r.intent)));
}

function firstSentenceDone(s) {
  return /[.!?](?:\s|$)/.test(String(s || '').trim());
}

/**
 * Wraps a turn's events. probe: the object routeStream hands the voice reader (pPan once read).
 * log: where a quiet verdict is written.
 */
export async function* quietGate(events, line = {}, probe = {}, log = console.log) {
  if (line.addressedNow || callsPan(line.text, line.panName)) { yield* events; return; }
  const short = echoLine(line.text, line.history) || (noiseLine(line.text) && !askedBack(line.history) && !followUp(line));
  let held = [], said = '', open = false;
  const flush = function* () { const h = held; held = []; open = true; yield* h; };
  for await (const ev of events) {
    if (open) { yield ev; continue; }
    if (ev?.type === 'done') {
      const why = quietReason(line, ev.result, ev.result?.p_pan ?? probe.pPan);
      if (why) {
        log(`[quiet-gate] quiet (${why}), odds ${ev.result?.p_pan ?? probe.pPan ?? 'none'}: ${JSON.stringify(String(line.text || '').slice(0, 60))} -> ${JSON.stringify(String(ev.result?.response || '').slice(0, 60))}`);
        // Other events held with the reply (an interpreter note, a mode) still go out; its words do not.
        for (const h of held) if (h?.type !== 'chunk') yield h;
        held = []; open = true;
        yield { type: 'chunk', text: '' };
        const { response, hold_ms, speech_act, ...rest } = ev.result || {};
        yield { ...ev, result: { ...rest, intent: 'ambient', response: '', addressed: 0.1, importance: 0.1, reason: why, quiet_was: String(response || '').slice(0, 200) } };
        continue;
      }
      yield* flush();
      yield ev;
      continue;
    }
    if (ev?.type !== 'chunk' || !String(ev.text || '')) { if (held.length) held.push(ev); else yield ev; continue; }
    held.push(ev);
    said += ev.text;
    const p = probe.pPan;
    if (typeof p === 'number' && p >= BAR) { yield* flush(); continue; }
    if (short) {
      // No odds by the first words: a path that never asked the reader, the rule has nothing to go on.
      if (typeof p !== 'number') yield* flush();
      continue;   // else held whole: the done event decides
    }
    if (FAULT.test(said)) continue;
    if (!firstSentenceDone(said) && said.length < 90) continue;
    if (typeof p === 'number' && p < NOT_SURE_BAR && (NOT_SURE.test(said) || MAYBE_NOT_SURE.test(said))) continue;
    yield* flush();
  }
  if (held.length) yield* flush();
}

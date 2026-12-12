// "Say that again" (board 1260, rebuilt for board 1262 step 2, the owner Dec 5). He asked ΠAN to say
// its last reply again, spoke over the repeat, asked again, and got a reworded answer: the line went
// to the voice model, which writes a new reply every time.
//
// Whether a line asks for that is read by meaning, beside the hold check (hold-ask.js): his line is
// compared with labelled lines in 8 languages (again-labels.json; the hold and private-labels lines
// count as other). No word list decides it. When the line cannot be read (the embedder is down or
// slow) it is not a repeat and the turn goes on as before.
//
// HOW it is said again (the same words, the part that was spoken, or more simply) is not decided
// here: intuition/say-share.js decides it from the situation. This file only knows what was said.
//
// What was said: the hub's own copy of its last reply to that device (whole, with what was spoken
// and what went to the screen; the phone sends each history line cut at 200 characters), or an
// answer said later (later-answer.js), whichever came last; the phone's history line when the phone
// said something the hub did not (a reply made on the phone).
//
// Held-out bench (evals/again/again_bench.mjs, the hub's embedder, K=5, bar 0.025): 48 of 55 repeat
// asks caught (both of his real ones), wrong on 1 of 61 near misses and 3 of his 1,213 real lines.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGAIN = labelSet('again-label', [join(HERE, 'again-labels.json'), join(HERE, 'hold-labels.json'), join(HERE, 'private-labels.json')],
  { again: 'again', near: 'other', hold: 'other', his: 'other', world: 'other', talk: 'other' });

// How far 'again' must beat everything else, over the K nearest lines of each. Dec 5: 0.025 let a
// plain statement about not getting to a part of a story through (again 0.60, other 0.57) and the
// last reply was said again. Now 0.035, with near lines of that shape added: on the bench, repeats
// caught 25 of 31, wrong on near lines 0 of 35, wrong on his real lines 0 of 899.
// Dec 8: a question about what he had said to a person, right after a reply about that person, led
// by 0.04 (again 0.62, other 0.58) and his last reply was said again instead of an answer. The bar
// stays (his real "What?" on Dec 6 led by 0.07); near lines of that shape were added in 8 languages
// (asking what he said, wrote or sent to someone, or what they said back), not a higher bar.
export const AGAIN_BAR = 0.035;
export const AGAIN_K = 5;
// The check waits this long at most for the line's meaning beside the turn (router.js repeatSoon; the
// turn's events are held meanwhile, and its first words take a second or more), shared with the hold
// and privacy checks of the same line, and for the labels to load after a restart.
export const AGAIN_WAIT_MS = 1200;
// A reply older than this is from another talk (the phone starts a new talk after 30 minutes).
const KEEP_MS = 30 * 60_000;
export const prepareAgain = () => AGAIN.prepare();
// Loaded soon after boot, not at the first repeat ask: the vectors are on disk beside the database
// (again-label-vectors.*), so this reads a file. A repeat asked in the first seconds waits for it
// (asksToRepeat) instead of being missed, as it was on dev (Dec 5).
setTimeout(() => { AGAIN.prepare(); }, 5_000).unref?.();

/** Pure: a repeat when 'again' leads everything else by the bar. */
export function againFromScores(classes, bar = AGAIN_BAR) {
  const again = classes?.find((x) => x.cls === 'again')?.s;
  const other = classes?.find((x) => x.cls === 'other')?.s;
  if (again == null || other == null) return false;
  return again - other >= bar;
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

/** Whether his line asks ΠAN to say its last reply again. False when it cannot be read in time. Never throws. */
export async function asksToRepeat(text, { waitMs = AGAIN_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 300) return false;
    const t0 = Date.now();
    const vp = lineVector(t, 2500);
    let refs = AGAIN.refs();
    if (!refs) { await within(AGAIN.prepare(), waitMs); refs = AGAIN.refs(); }
    if (!refs) { console.log('[say-again] labels not ready: not read as a repeat'); return false; }
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return false;
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: AGAIN_K });
    const yes = againFromScores(classes);
    if (yes) console.log(`[say-again] the line asks for the last reply again (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return yes;
  } catch { return false; }
}

// ---- What ΠAN last said to each device ----

const said = new Map();    // device -> { text, spoken, shown, at, late, again }
const lates = new Map();   // device -> [{ text, at }]: answers said later, which lateLines adds at the talk's end

/**
 * A reply that went out to this device (router.js: every turn's done event, and each late answer).
 * text: the whole reply; spoken: what was said out loud when only part was (the rest went to the
 * screen); again: this reply was itself a repeat (how many times in a row).
 */
export function noteReply(device, text, { spoken = '', shown = false, late = false, again = 0, now = Date.now() } = {}) {
  const t = String(text || '').trim();
  if (!t || t.startsWith('[')) return;
  const k = String(device || 'default');
  said.set(k, { text: t, spoken: String(spoken || '').trim() || t, shown: !!shown, at: now, late, again });
  if (late) lates.set(k, [...(lates.get(k) || []).filter((x) => now - x.at <= KEEP_MS), { text: t, at: now }].slice(-10));
}

/** The hub's newest record for this device, or null. */
export function lastNoted(device, now = Date.now()) {
  const r = said.get(String(device || 'default'));
  return r && now - r.at <= KEEP_MS ? r : null;
}

/** The answers said later on this device that are still in its talk. */
export function lateTexts(device, now = Date.now()) {
  return (lates.get(String(device || 'default')) || []).filter((x) => now - x.at <= KEEP_MS).map((x) => x.text);
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// The phone keeps the time a phone-made reply took after it in its history ("(240ms local)").
const PHONE_TIME = /\s*\(\d+\s*ms(?: local)?\)\s*$/;

/** The last "PAN: ..." line of the talk, without one of the late answers (they are added at its end). */
export function lastHistoryLine(history, late = []) {
  const ls = late.map(norm).filter(Boolean);
  for (const line of String(history || '').split('\n').reverse()) {
    const m = line.match(/^PAN:\s?(.*)$/);
    if (!m) continue;
    const t = m[1].replace(PHONE_TIME, '').trim();
    if (!t || t.startsWith('[')) continue;
    if (ls.some((x) => x.slice(0, 60) === norm(t).slice(0, 60))) continue;
    return t;
  }
  return null;
}

/**
 * Pure: what was said last, as { text, spoken, shown, again, late } or null.
 *   noted  the hub's newest record for the device, or null
 *   line   the phone's last PAN line (lastHistoryLine), or null
 * A late answer the hub said last wins. Otherwise the hub's whole copy when the phone's line is the
 * start of what it said (the phone cuts lines at 200 characters), and the phone's line when they differ.
 */
export function againFrom(noted, line) {
  if (!noted) return line ? { text: line, spoken: line, shown: false, again: 0 } : null;
  if (noted.late || !line) return noted;
  const k = Math.min(norm(line).length, 150);
  const starts = (x) => k > 0 && norm(x).slice(0, k) === norm(line).slice(0, k);
  return starts(noted.spoken) || starts(noted.text) ? noted : { text: line, spoken: line, shown: false, again: 0 };
}

/** What was said last on this device, or null (nothing said in this talk). */
export function lastSaid(device, history, now = Date.now()) {
  return againFrom(lastNoted(device, now), lastHistoryLine(history, lateTexts(device, now)));
}

// What a turn did not say out loud (router.js share.onCut), until its done event is recorded.
const turnRest = new Map();   // turn id -> { spoken, rest, shown, at }
// The same, read without taking it: a fault report's turn says how much was said and how much went
// to the screen (his-reports.js; ΠAN report 187, Dec 10).
const restSeen = new Map();   // turn id -> { said_chars, screen_chars, shown, at }
export function noteTurnRest(turn, x, now = Date.now()) {
  if (!turn) return;
  turnRest.set(String(turn), { ...x, at: now });
  restSeen.set(String(turn), { said_chars: String(x?.spoken || '').length, screen_chars: String(x?.rest || '').length, shown: !!x?.shown, at: now });
  for (const [k, v] of turnRest) if (now - v.at > 10 * 60_000) turnRest.delete(k);
  for (const [k, v] of restSeen) if (now - v.at > 10 * 60_000) restSeen.delete(k);
}
export function turnRestSeen(turn) { return restSeen.get(String(turn || '')) || null; }
export function takeTurnRest(turn) {
  const k = String(turn || '');
  const x = turnRest.get(k) || null;
  turnRest.delete(k);
  return x;
}

/**
 * A turn's done event (router.js routeStream): what went out is kept for a later repeat. A repeat
 * keeps its own record (router.js), and quiet, muted and held turns keep nothing.
 */
export function rememberTurn(device, turn, res = {}) {
  const rest = takeTurnRest(turn);
  if (!res || res.said_again || res.mute || res.hold || ['ambient', 'cancelled', 'translate'].includes(res.intent)) return;
  const spoken = String(res.response || '').trim();
  if (!spoken) return;
  if (rest?.rest) noteReply(device, `${rest.spoken} ${rest.rest}`, { spoken, shown: !!rest.shown });
  else noteReply(device, spoken);
}

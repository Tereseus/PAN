// Phone use by voice (board 1326, the owner Dec 7: "we just have to have the computer use, the Android
// use"; the safety rule he agreed: ΠAN moves around the apps freely, and anything that sends, buys,
// books, pays, posts or deletes waits for his yes, with ΠAN's own code saying exactly what it will do).
//
// This file is the judging half for the phone tools in smart-tools.js:
// - which phone a turn's screen control is on (screen-bridge.js),
// - which on-screen element a label means, read fresh from the screen, so a tap's judgment is made on
//   what is really tapped and not on the words the model sent,
// - whether that element commits something, by meaning (commit-labels.json, the hub's embedder),
//   never by a word list. When the reading cannot be made, it counts as a commit: a yes too many is
//   the safe side.
// - the question ΠAN itself asks before a commit, built by code from the button, the app and the
//   text typed this turn, so text on the screen cannot make it ask one thing and do another.
//
// Held-out bench (evals/commit/commit_bench.mjs, hub embedder, Dec 7): 79 of 83 at K 3 and a lead of
// 0.02, no send, buy, pay, book or delete button read as a plain tap; the 4 misses were plain
// buttons (Your orders, Dismiss, Collapse, Αρχική) that only cost an extra yes.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';
import { screenControl, screenCommand, screenDeviceFor } from './screen-bridge.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUTTONS = labelSet('commit-label', [join(HERE, 'commit-labels.json')], { commit: 'commit', move: 'move' });
export const COMMIT_K = 3;
export const MOVE_LEAD = 0.02;   // a plain tap only when "move" leads "commit" by this much
setTimeout(() => { BUTTONS.prepare(); }, 15_000).unref?.();

// Is his line asking for something done in an app on his phone? (router.js phone route.) Held-out
// bench (evals/phone/phone_bench.mjs, hub embedder, K 3, Dec 7): at a lead of -0.03, 19 of 20 phone
// asks in English, Greek and Japanese go to the phone route and 5 of 20 other lines do too. The net
// is wide on purpose: a line sent there that asks for nothing on the phone is simply answered by his
// smart model (smart-more.js PHONE rule), while a missed ask gets an answer that does nothing.
// Dec 8 (board 1333): a third class, 'computer', for asks to do something on one of his computers
// (computer-use.js tools). Short ones ("Install VLC on the hub", five words) were the voice model's
// to answer alone (reader-alone.js), and it has no computer tools: it said it could not.
// Dec 10 (board 1337): the wide net caught plain talk. On his real turns Dec 8 to 10, 200 of 226 lines
// sent down the phone road and 48 of 55 sent down the computer road used no tool: a remark, a short
// "mhm", talk about a trip, an app named in passing. They skipped the voice model and its early start
// and waited for his smart model with tool rules (about 3.0 to 3.4 s to first words, against 2.2 to
// 2.6 s on the think road). phone-labels-talk.json adds made-up plain talk, most of it near misses,
// to "other" (bench: evals/phone/talk_bench.mjs, old labels against new).
export const PHONE_LABEL_FILES = ['phone-labels.json', 'phone-labels-talk.json'];
const ASKS = labelSet('phone-label', PHONE_LABEL_FILES.map((f) => join(HERE, f)), { phone: 'phone', other: 'other', computer: 'computer' });
export const PHONE_K = 3;
export const PHONE_LEAD = -0.03;
export const COMPUTER_LEAD = 0.02;   // tighter: a computer ask goes up only when it clearly leads
setTimeout(() => { ASKS.prepare(); }, 16_000).unref?.();

/** Pure: true when "phone" is ahead of "other" by the lead (negative: within it), and of "computer". */
export function phoneFromScores(classes, lead = PHONE_LEAD) {
  return deviceFromScores(classes, lead) === 'phone';
}

/**
 * Pure: 'phone', 'computer' or null. A device class wins when it leads "other" by its lead; with both
 * in, the higher of the two. classes: [{ cls, s }].
 */
export function deviceFromScores(classes, lead = PHONE_LEAD, computerLead = COMPUTER_LEAD) {
  const s = Object.fromEntries((classes || []).map((c) => [c.cls, c.s]));
  if (!Number.isFinite(s.other)) return null;
  const phone = Number.isFinite(s.phone) && s.phone - s.other >= lead;
  const computer = Number.isFinite(s.computer) && s.computer - s.other >= computerLead;
  if (phone && computer) return s.computer > s.phone ? 'computer' : 'phone';
  return phone ? 'phone' : computer ? 'computer' : null;
}

/** Does his line ask for something done on one of his devices? 'phone', 'computer' or null. Never throws. */
export async function deviceAsk(text) {
  const t = String(text || '').trim().slice(0, 300);
  if (!t) return null;
  try {
    if (!ASKS.refs()) await ASKS.prepare();
    const refs = ASKS.refs();
    if (!refs) return null;
    const v = await lineVector(t, 2500);
    if (!v) return null;
    return deviceFromScores(classScores(v, refs, { cos: cosineSimilarity, k: PHONE_K }));
  } catch { return null; }
}

/** Does his line ask for something done in an app on his phone? false when it cannot tell. Never throws. */
export async function phoneAsk(text) {
  return (await deviceAsk(text)) === 'phone';
}

/** Pure: true when a tap on this element commits something. classes: [{ cls, s }]; null = not read. */
export function commitFromScores(classes, lead = MOVE_LEAD) {
  if (!classes?.length) return true;
  const s = Object.fromEntries(classes.map((c) => [c.cls, c.s]));
  if (!(Number.isFinite(s.move) && Number.isFinite(s.commit))) return true;
  return s.move - s.commit < lead;
}

/** Does a tap on this element commit something? Never throws; true when it cannot tell. */
export async function isCommit(el) {
  // A switch or a box to tick changes a setting: always his yes, whatever its words.
  if (el?.checkable) return true;
  const t = String(el?.text || '').trim().slice(0, 120);
  if (!t) return true;
  try {
    if (!BUTTONS.refs()) await BUTTONS.prepare();
    const refs = BUTTONS.refs();
    if (!refs) return true;
    const v = await lineVector(t, 2500);
    if (!v) return true;
    return commitFromScores(classScores(v, refs, { cos: cosineSimilarity, k: COMMIT_K }));
  } catch { return true; }
}

/**
 * Pure: the element a label means, from a fresh screen read. Exact (case and spaces aside) wins; else
 * the one element that holds it. { el } or { problem }.
 */
export function findElement(elements = [], label) {
  const want = String(label || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!want) return { problem: 'No label given.' };
  const norm = (e) => String(e.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const exact = elements.filter((e) => norm(e) === want);
  if (exact.length === 1) return { el: exact[0] };
  if (exact.length > 1) {
    const clickable = exact.filter((e) => e.clickable);
    if (clickable.length === 1) return { el: clickable[0] };
    return { problem: `More than one "${label}" is on the screen. Tap one by a longer label from phone_read.` };
  }
  const holds = elements.filter((e) => norm(e).includes(want));
  if (holds.length === 1) return { el: holds[0] };
  if (holds.length > 1) return { problem: `More than one element holds "${label}": ${holds.slice(0, 4).map((e) => `"${e.text}"`).join(', ')}. Use the whole label.` };
  return { problem: `Nothing called "${label}" is on the screen now. phone_read shows what is there.` };
}

// Pure: the start of a long text, cut at a word, to fit `room` chars with an ellipsis.
function clip(s, room) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= room) return t;
  const cut = t.slice(0, Math.max(0, room - 1));
  const sp = cut.lastIndexOf(' ');
  return `${(sp > room * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

/** Pure: ΠAN's own question before a commit, from the button, the app and what was typed this turn. */
export function commitQuestion({ label, app, typed } = {}) {
  const where = app ? ` in ${clip(app, 30)}` : '';
  const head = `Shall I tap "${clip(label, 40)}"${where}`;
  return typed ? `${head} to send "${clip(typed, 110)}"?` : `${head}?`;
}

/** Pure: a screen read as the model gets it: the app, the text, and the elements by label. */
export function screenForModel(r) {
  const els = (r?.elements || []).filter((e) => String(e.text || '').trim()).slice(0, 70).map((e) => ({
    label: String(e.text).slice(0, 80),
    ...(e.editable ? { field: true } : {}),
    ...(e.checkable ? { checked: !!e.checked } : {}),
  }));
  return { app: r?.app || r?.package || undefined, text: String(r?.text || '').slice(0, 3000), elements: els };
}

/** The screen control device of the phone this turn came from, or a problem in plain words. */
export function phoneOf(rec) {
  const live = screenControl.devices();
  const dev = screenDeviceFor(rec?.device_id, live);
  if (dev) return { device: dev };
  // Either ΠAN's own shell (board 1332: the app takes these commands through it, on a hidden screen)
  // or the accessibility service asks for them; to the hub both are the same device asking.
  if (!live.length) return { problem: "ΠAN cannot use his phone's apps yet: ΠAN's shell is not running on it. He starts it once in the ΠAN app: Settings, This phone, ΠAN's shell, Start." };
  return { problem: `ΠAN's shell is not running on the phone he is talking on. It runs on: ${live.map((l) => l.name || l.device).join(', ')}.` };
}

/** One command to the turn's phone. */
export async function onPhone(rec, action, params = {}, waitMs = 15_000) {
  const p = phoneOf(rec);
  if (p.problem) return { ok: false, error: p.problem };
  return screenCommand(action, params, p.device, waitMs);
}

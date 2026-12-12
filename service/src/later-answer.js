// Answer later (board 1237, the owner Dec 5 2026, after a lesson on full duplex voice: the voice keeps
// the talk going while the deeper model works, and brings the result back when it is ready).
//
// Until now a line handed to his smart model held the turn: nothing was said until its first words,
// and when they had not come in SMART_FIRST_MS (9 s) the hub model answered instead, a worse answer.
// Now, past LATER.deferMs with no words, the voice says one short line ("still on it, I'll tell you
// when I have it") and the turn ends, so he can talk about other things. The smart model's answer
// is finished in the background and spoken on the same device when the floor is free: he is not
// talking (no sound coming up from that device), no turn of that device is in flight, and the last
// one ended a moment ago; never while ΠAN is holding the floor for him (floor-hold.js).
//
// His real December turns (hub voice-timing, 111 turns on the smart paths): first words reach the
// phone 1.9 to 3.7 s after the line at the middle, 6.7 s at worst. The defer point sits above all of
// them, so a normal answer is never cut into "later" plus a second line one second after it.
//
// The answer goes as a spoken note to the device that asked (the same way a Claude thread's late
// answer does, thread-relay.js), and into the talk the hub hands the models on the next turns
// (lateLines), because the phone does not keep spoken notes in its own history.
//
// Setting voice_answer_later 'off' turns it off (on by default). Not on bench devices, not while
// interpreting, not in a call: router.js decides where it applies; this file only does the work.

import { get } from './db.js';
import { holding } from './floor-hold.js';

export const LATER = {
  deferMs: 7500,          // no first words by then: say the short line and finish in the background
  quietMs: 1500,          // the device has been quiet this long (no sound, no turn) before it is spoken
  maxWaitMs: 10 * 60_000, // an answer nobody had a free moment for is dropped
  keepMs: 30 * 60_000,    // how long a late answer stays in the talk handed to the models
  workMs: 120_000,        // the background answer's own time limit
  startMs: 30_000,        // the smart model's first words in the background; past it the next model in the chain answers
};

/** The wait before the short line: LATER.deferMs, or the setting voice_answer_later_ms (300 to 30000, for tests). */
export function laterDeferMs() {
  try {
    const v = Number(String(get("SELECT value FROM settings WHERE key = 'voice_answer_later_ms'")?.value || '').replace(/^"|"$/g, ''));
    if (Number.isFinite(v) && v >= 300 && v <= 30_000) return v;
  } catch {}
  return LATER.deferMs;
}

/** Whether answering later is on (setting voice_answer_later; on unless 'off'). */
export function laterOn() {
  try { return String(get("SELECT value FROM settings WHERE key = 'voice_answer_later'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase() !== 'off'; } catch { return true; }
}

// The few lines this feature says, in the languages ΠAN is benched in. Output only: nothing here
// decides anything. Any other language gets English, as one-moment.js does.
const SAY = {
  en: { ack: "I'm still working on that. I'll tell you when I have it.", back: 'About what you asked before: ', fail: "Sorry, I couldn't get that answer." },
  el: { ack: 'Το δουλεύω ακόμα. Θα σου πω μόλις το έχω.', back: 'Για αυτό που ρώτησες πριν: ', fail: 'Συγγνώμη, δεν μπόρεσα να βρω την απάντηση.' },
  ja: { ack: 'まだ考えています。分かったらお伝えしますね。', back: 'さっきの質問ですが、', fail: 'すみません、答えが出せませんでした。' },
  es: { ack: 'Todavía estoy en ello. Te lo digo en cuanto lo tenga.', back: 'Sobre lo que preguntaste antes: ', fail: 'Lo siento, no pude conseguir la respuesta.' },
  de: { ack: 'Ich arbeite noch daran. Ich sage es dir, sobald ich es habe.', back: 'Zu deiner Frage von vorhin: ', fail: 'Tut mir leid, ich habe keine Antwort bekommen.' },
  fr: { ack: "J'y travaille encore. Je te le dis dès que je l'ai.", back: "Pour ta question d'avant : ", fail: "Désolé, je n'ai pas pu obtenir la réponse." },
  it: { ack: 'Ci sto ancora lavorando. Te lo dico appena ce l\'ho.', back: 'Su quello che mi hai chiesto prima: ', fail: 'Scusa, non sono riuscito ad avere la risposta.' },
};

/** Pure: the language to speak in, from the one the hub heard, else the line's script. */
export function sayLang(text = '', heard = null) {
  const h = String(heard || '').toLowerCase().slice(0, 2);
  if (SAY[h]) return h;
  const t = String(text || '');
  if (/[Ͱ-Ͽἀ-῿]/.test(t)) return 'el';
  if (/[぀-ヿ一-鿿]/.test(t)) return 'ja';
  return 'en';
}
export const sayFor = (lang) => SAY[lang] || SAY.en;

// ---- Who is talking, per device: sound coming up, turns in flight, when the last one ended ----

const devs = new Map();   // device -> { soundAt, open, endedAt, startAt }
const dev = (d) => { const k = String(d || 'default'); if (!devs.has(k)) devs.set(k, { soundAt: 0, open: 0, endedAt: 0, startAt: 0 }); return devs.get(k); };

/** A piece of his sound came up from this device (routes/api.js /voice/audio-chunk). */
export function noteSound(device, now = Date.now()) { dev(device).soundAt = now; }
/** A turn of this device started (routes/api.js /query/stream). */
export function noteTurnStart(device, now = Date.now()) { const s = dev(device); s.open++; s.startAt = now; }
/** A turn of this device ended, however it ended. */
export function noteTurnEnd(device, now = Date.now()) { const s = dev(device); s.open = Math.max(0, s.open - 1); s.endedAt = now; }

/** Pure on its inputs: whether the floor is free on this device now. */
export function floorFree(device, now = Date.now(), { quietMs = LATER.quietMs, held = holding } = {}) {
  const s = dev(device);
  if (s.open > 0) return false;
  if (now - Math.max(s.soundAt, s.endedAt) < quietMs) return false;
  try { if (held(device, now)) return false; } catch {}
  return true;
}

// ---- The late answers said on each device, for the talk handed to the models ----

const said = new Map();   // device -> [{ text, at }]

/** The late answers of this device to add to its talk, as "PAN: ..." lines not already in it. */
export function lateLines(device, history = '', now = Date.now(), keepMs = LATER.keepMs) {
  const list = (said.get(String(device || 'default')) || []).filter((x) => now - x.at <= keepMs);
  const h = String(history || '');
  const add = list.filter((x) => !h.includes(x.text.slice(0, 60))).map((x) => `PAN: ${x.text}`);
  return add.length ? `${h ? `${h.trim()}\n` : ''}${add.join('\n')}` : history;
}
function remember(device, text, now) {
  const k = String(device || 'default');
  const list = (said.get(k) || []).filter((x) => now - x.at <= LATER.keepMs);
  list.push({ text, at: now });
  while (list.length > 10) list.shift();
  said.set(k, list);
}
/**
 * Words ΠAN said on a device outside a voice turn (a thread's answer, its own spoken note; board
 * 1313): into this device's talk like a late answer, so the next turn's model knows they were said.
 */
export function noteSaidLater(device, text, now = Date.now()) { const t = String(text || '').trim(); if (t) remember(device, t, now); }

// ---- The reply's envelope ----

/**
 * The voice roads stream a reply as a JSON envelope, {"to":"pan","response":"...","intent":...}
 * (router.js plainAsReply), which the turn's reader takes apart. The short line goes out in it, and a
 * late answer collected from it is unwrapped. Pure. A tag reply ([AMBIENT], [WAIT]) is no answer: ''.
 */
export const envelope = (line) => JSON.stringify({ to: 'pan', response: String(line || ''), intent: 'query', addressed: 0.9 });
export function replyText(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  if (t[0] !== '{') return t;
  let r = null;
  try { r = String(JSON.parse(t).response ?? ''); } catch {
    // Cut short (the model stopped mid reply): the response field as far as it came.
    const m = t.match(/"response"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (m) { try { r = JSON.parse(`"${m[1].replace(/\\$/, '')}"`); } catch { r = m[1]; } }
  }
  r = String(r || '').trim();
  return /^\[/.test(r) ? '' : r;
}

// ---- The work ----

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/**
 * Speaks a late answer on the device once the floor is free. deliver(text) queues the spoken note.
 * turnsSince: whether he had another turn since he asked (then it starts "About what you asked
 * before"). Returns 'said', 'dropped' (no free moment in maxWaitMs) or 'empty'.
 */
export async function deliverWhenFree(device, text, { lang = 'en', askedAt = Date.now(), deliver, now = () => Date.now(), wait = sleep, stepMs = 300, maxWaitMs = LATER.maxWaitMs, quietMs = LATER.quietMs, held = holding } = {}) {
  const body = String(text || '').trim();
  if (!body) return 'empty';
  const start = now();
  while (!floorFree(device, now(), { quietMs, held })) {
    if (now() - start > maxWaitMs) { console.log(`[answer-later] no free moment on ${device} in ${Math.round(maxWaitMs / 60_000)} min: dropped`); return 'dropped'; }
    await wait(stepMs);
  }
  const moved = dev(device).startAt > askedAt;   // he had another turn after the line went up
  const out = moved ? sayFor(lang).back + body : body;
  deliver(out);
  remember(device, out, now());
  console.log(`[answer-later] said on ${device}: ${out.length} chars, ${Math.round((now() - askedAt) / 1000)} s after the line${moved ? ', after other talk' : ''}`);
  return 'said';
}

/**
 * Wraps a reply stream (sentences, as router.js plainAsReply yields them). When its first piece
 * comes within deferMs it is passed through as before. Otherwise the ack line is yielded, the turn
 * ends, and the rest is collected in the background and handed to later(text) (or later('', err)).
 * abort: the background work's own AbortController; it is aborted when the turn is cancelled before
 * the line is said, and left alone afterwards (the turn's own signal ends with the turn).
 */
export async function* answerLater(stream, { deferMs = LATER.deferMs, ack, later, workMs = LATER.workMs, onDefer = () => {}, decode = (t) => t } = {}) {
  const it = stream[Symbol.asyncIterator]();
  const first = it.next();
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r('late'), deferMs); timer.unref?.(); });
  const won = await Promise.race([first.then((v) => ({ v }), (e) => ({ e })), late]);
  clearTimeout(timer);
  if (won !== 'late') {
    if (won.e) throw won.e;
    if (won.v.done) return;
    yield won.v.value;
    while (true) {
      const n = await it.next();
      if (n.done) return;
      yield n.value;
    }
  }
  onDefer();
  // Started before the line is yielded: a turn that stops reading after the short line (the usual
  // case) never resumes this generator, and the answer was never collected (dev, Dec 5).
  // The background: the first piece is still on its way; collect it and the rest.
  (async () => {
    const parts = [];
    const stop = setTimeout(() => { try { it.return?.(); } catch {} }, workMs);
    stop.unref?.();
    try {
      let n = await first;
      while (!n.done) { parts.push(typeof n.value === 'string' ? n.value : String(n.value?.text ?? '')); n = await it.next(); }
      later(decode(parts.join('')).replace(/\s+/g, ' ').trim());
    } catch (e) {
      later(decode(parts.join('')).replace(/\s+/g, ' ').trim(), e);
    } finally { clearTimeout(stop); }
  })();
  yield ack;
}

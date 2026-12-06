// "Use the smart model more" (the owner, Dec 2 2026): a switch that sends more turns to the person's
// own smart model instead of the hub's small models. For almost everyone the smart model is a cloud
// model, so a turn goes up only when it holds nothing of the person's private life; a private turn
// stays on the hub as before.
//
// Setting smart_model_more: 'on' (every device), 'all' (every device, private lines too, scrubbed),
// 'bench' (devices ending in -bench), else off.
// When on (router.js):
//   - the voice model keeps only short talk and its own actions (as voice_reader_alone);
//   - the lines it hands up ([THINK] and the rest) and questions about the world go to the smart
//     model first, the hub model behind it when the smart model does not start in time;
//   - a line that reads as private by meaning (private-labels.json: health, money, the people close
//     to him, where he is, private work, accounts, legal matters, what he told PAN) stays on the hub.
// What goes up: his line, the last few lines of the talk and the date. Never his name, where he is,
// his memory or his notes. The prompt is scrubbed on the way (anonymizeForAI: emails, numbers, card
// and ID numbers, addresses) and his people and towns are swapped for stand-ins (mask.js) because the
// smart model is a cloud model.
//
// Private or not is decided by meaning, never by words: the line's embedding is compared with
// labelled lines in 15 languages and slang. When it cannot be read (the embedder is down, the labels
// are not ready) the line counts as private and stays home.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { get, run } from './db.js';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';
import { SAY_SIZED, SAY, SIZE } from './reply-size.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRIVATE = labelSet('private-label', join(HERE, 'private-labels.json'), { his: 'his', world: 'world', talk: 'talk' });

// World and talk must win clearly; a close call stays home. Held-out bench, Dec 2 (668 made-up lines
// in 15 languages and slang, evals/smart-more/private_bench.mjs; only a line read as world leaves the
// house): at 0.03, 1 of 241 private lines would go up (a product code name, in Japanese), 203 of 248
// plain ones go up (Greek keeps the most home) and 167 of 179 short talk lines stay with the voice
// model. At 0.02: 3 private up, 208 plain; at 0.05: 1 and 184.
export const PRIVATE_BAR = { over: 0.03 };
// The smart model's first word, past which the hub model answers instead. Claude through the
// person's sign in starts in about 2 to 4 s.
export const SMART_FIRST_MS = 9000;
export const prepareSmartMore = () => PRIVATE.prepare();
setTimeout(() => { PRIVATE.prepare(); }, 90_000).unref?.();

const moreSetting = () => {
  try { return String(get("SELECT value FROM settings WHERE key = 'smart_model_more'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase(); } catch { return ''; }
};
/** Whether the switch is on for this device. */
export function smartMoreOn(deviceId) {
  const v = moreSetting();
  return v === 'on' || v === 'all' || (v === 'bench' && /-bench$/.test(String(deviceId || '')));
}
/**
 * 'all' (the owner, Dec 3: "or it should be anonymized"): every line that needs more than the
 * voice model goes to the smart model, his private ones too, scrubbed on the way (anonymizeForAI
 * and mask.js). For a smart model that is his own (his Claude plan), not a shared cloud model.
 */
export function smartMoreAll(deviceId) {
  return smartMoreOn(deviceId) && moreSetting() === 'all';
}

/**
 * "Send everything to my smart model" (the owner, Dec 4: "just send it all to the cloud if you want
 * the smart stuff"): the app's switch for 'all'. On: 'all' (the smart model more, private lines and
 * photos too). Off: back to 'on', the smart model more for what holds nothing private.
 */
export function setSmartAll(on) {
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model_more', :v, datetime('now','localtime'))", { ':v': on ? 'all' : 'on' });
  return !!on;
}

/**
 * The one dropdown at the top of Privacy (board 1222, the owner Dec 4: the two switches should be one):
 * 'off', 'on' (the smart model for what holds nothing private), 'all' (everything, scrubbed) or
 * 'bench' (benchmark devices only, set by hand). The same setting as the two switches below.
 */
export const SEND_MODES = ['off', 'on', 'all'];
export function smartSendMode() {
  const v = moreSetting();
  return v === 'on' || v === 'all' || v === 'bench' ? v : 'off';
}
/** Set it from the dropdown. Anything not one of SEND_MODES is refused (null). */
export function setSmartSend(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (!SEND_MODES.includes(m)) return null;
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model_more', :v, datetime('now','localtime'))", { ':v': m === 'off' ? '' : m });
  return m;
}

/** Turn the switch on or off for every device (the phone's Smart model settings). */
export function setSmartMore(on) {
  // Turning it on keeps 'all' when that was set (the owner's hub); off is off.
  const v = on ? (moreSetting() === 'all' ? 'all' : 'on') : '';
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model_more', :v, datetime('now','localtime'))", { ':v': v });
  return !!on;
}

/**
 * Pure: what kind of line it is from the class scores, best first: 'world' (nothing private, for
 * the smart model), 'talk' (short everyday talk, the voice model's own) or 'his' (private, stays
 * on the hub). 'world' and 'talk' must be clear of 'his' by the bar; a close call, or nothing to
 * read, is 'his'.
 */
export function kindFromScores(classes, bar = PRIVATE_BAR) {
  const top = classes?.[0];
  if (!top || top.cls === 'his') return 'his';
  const his = classes.find((x) => x.cls === 'his')?.s ?? 0;
  return top.s - his >= bar.over ? top.cls : 'his';
}
/** Pure: private unless "world" or "talk" wins clearly. */
export const privateFromScores = (classes, bar = PRIVATE_BAR) => kindFromScores(classes, bar) === 'his';

/**
 * His line by meaning: 'world', 'talk' or 'his'. 'his' when it cannot be read. Never throws.
 * Logs the scores only, never the words.
 */
export async function lineKind(text) {
  const t = String(text || '').trim();
  if (!t) return 'his';
  const refs = PRIVATE.refs();
  if (!refs) { PRIVATE.prepare(); console.log('[smart-more] labels not ready: stays home'); return 'his'; }
  const t0 = Date.now();
  // Read at the start of the turn (router.js privateSoon), so a little more time costs nothing.
  const v = await lineVector(t, 2500);
  if (!v) { console.log(`[smart-more] no embedding of the line in ${Date.now() - t0} ms: stays home`); return 'his'; }
  const classes = classScores(v, refs, { cos: cosineSimilarity });
  const kind = kindFromScores(classes);
  console.log(`[smart-more] ${kind === 'his' ? 'private, stays home' : kind === 'talk' ? 'short talk, the voice model' : 'nothing private, the smart model'}: ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
  return kind;
}
/** Whether his line reads as private, by meaning. True when it cannot be read. */
export const isPrivate = async (text) => (await lineKind(text)) === 'his';

const RULES = {
  THINK: 'This one needs real thought. Answer the way a smart friend would out loud: a real view and the reason for it. If he says you did not answer him, answer his last real question from the talk now. Never dodge.',
  LOST: 'He says your last answers missed his point. Read the talk again, find what he really asked, and answer that now. Admit the miss in a few words, never argue, and never ask him to repeat what is already in the talk.',
  ABOUT_TALK: 'He asks about this talk itself. Answer from the lines of the talk above, plainly.',
  PROJECT: 'He asks about one of his own projects. Answer from his project notes above, plainly. If they do not hold what he asked, say what they do hold and that the rest is not in his notes. Never make it up.',
  // memory-tool.js (board 1243): a question about his own past that ΠAN's quick search did not find.
  RECALL: 'He asks about his own past: something he did, decided or said, or what one of his projects or Claude threads did. Search his ΠAN memory for it (for the latest of a project or thread, search its name alone; try other words once if nothing fits), then answer plainly from the newest of what you found: what happened and when. If two searches find nothing, say so in one sentence. Never make it up.',
  KIND: 'He asks about his own chances or worth. Be honest and kind, with a real view and the reason for it.',
  ASKED: 'He asked you to come up with something yourself: a joke, an idea, a story, your opinion, or a question for him. Do it now; never just agree and never ask what he would like.',
  WORLD: 'He asked something that needs real knowledge or judgment. Answer it correctly and plainly with the real figure, step or reason. If it may have changed since you learned it, say so in a few words. Never make up a number, a date or a name.',
  // floor-hold.js (board 1226): the line above is everything he said since he asked ΠAN to wait.
  // Board 1252 (Dec 5): it kept waiting through a plain question to it, until he complained. The end
  // of the wait is his newest line being a finished thought meant for ΠAN, not only "I'm done".
  HOLD: 'He asked you to wait and not answer until he is done, and the line above is everything he has said since, in order. Decide from his newest line. If it is a finished thought meant for you (he asks you something, asks you to do something, turns to you for your view, or says he is done or wants your answer), answer all of it as one: what he was getting at, then your answer. Reply with only [WAIT] and nothing else only while he is plainly still in the middle of it: his newest line breaks off, only sets up more to come, or is said to someone else.',
};

/**
 * The prompt for the smart model: the date, the last few lines of the talk, his line and the rule.
 * history: the talk as the router has it ("User: ..." / "PAN: ..." lines).
 */
export function smartMorePrompt(kind, line, history = '', day = new Date().toDateString(), extra = '', after = '') {
  const last = String(history || '').split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Recent conversation:').slice(-6).join('\n');
  return [
    `Today is ${day}. You are PAN, his own voice assistant and a friend. He is talking to you out loud.`,
    // smart-context.js: who he is, the talk sheet, his memory, his project notes, where he is (by the scrub level).
    String(extra || '').trim(),
    last ? `The last lines of the talk:\n${last}` : '',
    `He just said: "${String(line || '').replace(/"/g, "'")}"`,
    // What only that kind needs to see next to his line (HOLD: his newest line and how it ended).
    String(after || '').trim(),
    RULES[kind] || RULES.THINK,
    // Sized by the kind of talk (reply-size.js, board 1219). Replay Dec 3: with more context the
    // replies grew, and a line asking for no reply got a whole explanation back.
    // HOLD leaves out the general wait rule: its kept lines open with his ask to wait, and that rule,
    // last in the prompt, kept the hold through a plain question to ΠAN (board 1252).
    kind === 'HOLD' ? `${SAY}

${SIZE}` : SAY_SIZED,
  ].filter(Boolean).join('\n\n');
}

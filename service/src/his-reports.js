// His notes and his reports, by voice and from the app, and the complaints ΠAN files by itself
// (the owner, Nov 28). Found that day: he said "Hey Pan, make a note that ..." and "send report that
// pan is slow", the voice model answered "Done. I've noted that." and no code kept anything.
//
//   - "make a note (that) X", "note that X", "remember that X": a note (memory_items, item_type
//     'note', where ΠAN's notes have always gone; the voice's memory facts read them).
//   - "send / make / file a report (that) X", "report that X": a report (fault_reports, kind
//     'his_report', fault-reports.js) with his words and the last turns on that device.
//   - Settings > Send a report in the app: POST /api/v1/reports, kind 'app'.
//   - He says something did not work ("that's wrong", "you didn't answer", "that took forever"),
//     with ΠAN's last words under 2 minutes old: kind 'complaint', after the turn, one per 3
//     minutes (more in that time are merged into it).
//
// Every report then gets a diagnosis in the background: his own Claude (the smart model, his
// login, never an outside API) reads his words and the turns, anonymized first, and says what went
// wrong, the likely cause in ΠAN's terms and a fix. Nothing waits on it. Bench turns and Don't
// remember turns keep nothing.
//
// And the voice model may never claim a save no code did (claimsAction / honestReply, router.js).
import { insert, all } from './db.js';
import { addReport, updateReport, getReport } from './fault-reports.js';
import { anonymizeForAI } from './anonymize.js';
import { benchContext, isBench } from './bench-context.js';
import { markTopic, currentTopic, turnsForReport } from './talk-topics.js';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { startReportThread } from './report-thread.js';
import { turnRestSeen } from './say-again.js';

// New reports go to the ΠAN thread by themselves (report-thread.js, board 1270).
if (!process.env.VITEST) startReportThread();

// ── Voice: what he asked to keep ────────────────────────────────────────────────────────────────

// Words in front of the request: a greeting, the name, a filler, a polite opener.
const LEAD = /^\s*(?:(?:hey|hi|hello|ok|okay|yo|so|and|um|uh|oh|right|alright|all right|please|pan|pam|ΠAN)[\s,.!]+)*(?:(?:can|could|would|will) you(?: please)?\s+|i (?:want|need|would like|'d like) you to\s+|please\s+)?/i;
const NOTE_RE = /^(?:make|take|write|jot down|put down|add) (?:a |another )?(?:quick |short )?note(?:\s+(?:that|of|about|saying|to say|for me|down))*\s*[:,-]?\s*(.*)$|^(?:note(?: down)?|write down|jot down) (?:that )\s*(.*)$|^(?:remember|don'?t forget) that\s+(?!(?:time|day|night|one|guy|girl|song|movie|film|place|thing|story|show|game)\b)(.*)$/i;
const REPORT_RE = /^(?:send|make|file|log|write|open|submit|create|put in) (?:a |another )?(?:bug |quick |fault )?report(?:\s+(?:that|about|saying|to say|on))*\s*[:,-]?\s*(.*)$|^report (?:that|a bug|a problem|an issue|this|it)\b\s*[:,-]?\s*(.*)$|^(?:send|file|log|put|save|make|turn|keep) (?:that|this|it)(?: (?:to|for) (?:pan|pam|ΠAN|yourself|the hub|me))? (?:in(?:to)? |as )(?:a |an )?(?:bug |fault )?report\b\s*[:,-]?\s*(.*)$/i;
const PRONOUN_ONLY = /^(?:that|this|it|what i (?:just )?said|what you (?:just )?said)\W*$/i;

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().replace(/^[,:;-]\s*/, '').replace(/[\s,;:-]+$/, '');
}

/**
 * Pure: is the line a request to keep a note or to file a report? Looks at each sentence, so the
 * phone's joined lines ("(an earlier line) Hey Pan, make a note of that.") still count.
 * Returns { kind: 'note' | 'report', body, before } or null. body '' = he named nothing yet;
 * before = the words in front of the request in the same line (what "that" points at).
 */
export function saveIntent(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 1200) return null;
  // A question is not a request: "do you remember that song?", "can you make a note app?".
  const parts = t.split(/(?<=[.!?])\s+/);
  for (let i = 0; i < parts.length; i++) {
    const sentenceAndRest = parts.slice(i).join(' ');
    const s = sentenceAndRest.replace(LEAD, '');
    if (/^\s*(?:do|did|does|is|are|was|were|have|has|what|when|where|who|why|how)\b/i.test(s)) continue;
    let m = REPORT_RE.exec(s);
    let kind = 'report';
    if (!m) { m = NOTE_RE.exec(s); kind = 'note'; }
    if (!m) continue;
    let body = clean(m.slice(1).find((x) => x !== undefined) || '');
    if (kind === 'note' && (/\?\s*$/.test(body) || /^to\s/i.test(body))) continue;   // a question, or a note to someone
    body = body.replace(/[.!]+$/, '');
    // "report that" with nothing after it reads as "report: that", which needs the talk.
    return { kind, body, before: clean(parts.slice(0, i).join(' ')) };
  }
  return null;
}

/** The last line of a history block, whoever said it, without its "User:" / "PAN:" label. */
export function lastHistoryLine(history) {
  const lines = String(history || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  return last ? clean(last.replace(/^[A-Za-zΠ ()]{1,40}:\s*/, '')) : '';
}

/** His own last line in a history block that is not itself a note or report request, or ''. */
export function lastOwnLine(history) {
  const lines = String(history || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (/^(?:PAN|ΠAN|Assistant)\s*:/i.test(l) || !/^[A-Za-zΠ ()]{1,40}:\s*/.test(l)) continue;
    const words = clean(l.replace(/^[A-Za-zΠ ()]{1,40}:\s*/, ''));
    if (!words || saveIntent(words)) continue;
    return words;
  }
  return '';
}

// His words read back to him: "I need to call the bank" -> "you need to call the bank".
const YOU = [[/\bI'm\b/gi, "you're"], [/\bI am\b/g, 'you are'], [/\bI've\b/gi, "you've"], [/\bI'll\b/gi, "you'll"], [/\bI'd\b/gi, "you'd"],
  [/\bmyself\b/gi, 'yourself'], [/\bmine\b/gi, 'yours'], [/\bmy\b/gi, 'your'], [/\bme\b/gi, 'you'], [/\bI\b/g, 'you']];
export function toYou(s) {
  let out = String(s || '');
  for (const [re, w] of YOU) out = out.replace(re, w);
  return out;
}

export function noteRow(body, source) {
  return insert(`INSERT INTO memory_items (item_type, content, context, confidence, classified_at, org_id)
    VALUES ('note', :c, :ctx, 1.0, datetime('now','localtime'), 'org_personal')`,
  { ':c': body.slice(0, 2000), ':ctx': JSON.stringify({ source }) });
}

/**
 * The voice path (router.js routeStream): keep what he asked for and say exactly what was kept.
 * Returns a result for the done event ({ intent, response, saved, ... }) or null when the line is
 * not such a request. Never says it saved something it did not.
 */
export function voiceSave(text, context = {}, { lastTurnsFn = lastTurns } = {}) {
  const ask = saveIntent(text);
  if (!ask) return null;
  let body = ask.body;
  // "Report that" means what HE said last, not ΠAN's reply: "create a report on that" kept ΠAN's
  // "Got it. I'll send that over." instead of his feedback two lines up (Nov 28).
  if (!body || PRONOUN_ONLY.test(body)) body = ask.before || lastOwnLine(context.conversation_history) || lastHistoryLine(context.conversation_history);
  body = clean(body).replace(/[.!]+$/, '');
  const noun = ask.kind === 'note' ? 'note' : 'report';
  if (!body) {
    return { intent: 'memory', speech_act: 'answer', addressed: 0.95, importance: 0.4, saved: false,
      response: ask.kind === 'note' ? 'What should the note say?' : 'What should the report say?' };
  }
  const store = benchContext.getStore();
  if (store?.forget) {
    return { intent: 'memory', addressed: 0.95, importance: 0.4, saved: false,
      response: `Don't remember is on, so I didn't keep that ${noun}.` };
  }
  const said = toYou(body).replace(/^\w/, (c) => c.toUpperCase());
  if (isBench()) {
    // A test line: the same words a real save gets, and nothing kept.
    return { intent: 'memory', addressed: 0.95, importance: 0.4, saved: false, bench: true,
      response: ask.kind === 'note' ? `Noted: ${said}.` : `Saved a report: ${said}.` };
  }
  try {
    if (ask.kind === 'note') {
      const id = noteRow(body, 'voice_note');
      if (!id) throw new Error('no row');
      console.log(`[his-reports] note kept (${body.length} chars)`);
      return { intent: 'memory', speech_act: 'answer', addressed: 0.95, importance: 0.5, saved: 'note', note_id: Number(id), response: `Noted: ${said}.` };
    }
    const device = context.device_id || null;
    const id = addReport({ kind: 'his_report', words: body, turns: lastTurnsFn === lastTurns ? reportTurns(device, `${body} ${text}`) : lastTurnsFn(device, 5), device });
    if (!id) throw new Error('no row');
    console.log(`[his-reports] his report #${id} kept, diagnosis next`);
    diagnoseLater(id);
    return { intent: 'memory', speech_act: 'answer', addressed: 0.95, importance: 0.5, saved: 'report', report_id: id, response: `Saved a report: ${said}.` };
  } catch (e) {
    console.warn(`[his-reports] could not keep the ${noun}: ${e.message}`);
    return { intent: 'memory', addressed: 0.95, importance: 0.5, saved: false, response: `I couldn't save that ${noun}. Nothing was kept.` };
  }
}

// ── The voice model's own claims ───────────────────────────────────────────────────────────────

// He asked for something to be kept or done later. Timers and alarms are left out: the device
// sets those itself.
const ASKS_ACTION = /\b(?:remind me|set (?:a |an |up a )?reminder|make (?:a )?note|take (?:a )?note|note (?:that|down|this)|write (?:that|this|it) down|jot (?:that |this |it )?down|remember (?:that|this|to)|don'?t (?:let me )?forget|save (?:that|this|it)|add (?:[\w'-]+ ){0,5}to (?:my|the) (?:[\w-]+ )?list|(?:send|file|make|log|submit) (?:a )?(?:bug )?report|report (?:that|this|it))\b/i;
// The reply says something was kept, set or sent.
const CLAIMS = /\b(?:i(?:'ve| have) (?:\w+ )?(?:noted|saved|logged|filed|reported|recorded|written|jotted|added|set|scheduled|created|sent|made a note)\b|i(?:'ll| will) (?:remind you|remember (?:that|this|it)|make a note|note (?:that|this|it)|save (?:that|this|it)|keep (?:that|this|it) in mind|add (?:that|this|it)|set a reminder|let (?:them|the (?:team|developers?)) know)\b|(?:reminder|note|report) (?:is |has been )?(?:set|saved|filed|sent|created|added|logged)\b|\bnoted\b|\bsaved (?:it|that|this)\b|\badded (?:it|that|this) to\b|\bset a reminder\b|^\W*(?:done|got it, done|all set)\W*(?:$|[.!]))/i;

export function asksForAction(text) {
  return ASKS_ACTION.test(String(text || ''));
}
export function claimsAction(reply) {
  return CLAIMS.test(String(reply || ''));
}

/**
 * The reply to speak. When his line asked for something kept or set later and the reply says it
 * was, but no code did it (this is only called on the model's reply), the honest line instead.
 */
export function honestReply(text, reply) {
  const r = String(reply || '');
  if (!r.trim() || r.trim().startsWith('[') || !asksForAction(text) || !claimsAction(r)) return reply;
  const t = String(text || '').toLowerCase();
  if (/remind me|reminder|don'?t (?:let me )?forget|remember to/.test(t)) return "I can't set reminders yet, so nothing was saved.";
  if (/\blist\b/.test(t)) return "I can't keep lists yet, so nothing was added.";
  if (/report/.test(t)) return 'I didn\'t file that. Say "send a report that" and what went wrong.';
  return 'I didn\'t save that. Say "make a note that" and what to keep.';
}

// ── The last turns ─────────────────────────────────────────────────────────────────────────────

// Per device, the last turns as they ended (api.js calls afterTurn on every real turn). In memory:
// a Craft swap empties it, and the turn book (situation_turns) stands in.
const RING = 60;   // a whole talk: reports take its topic (talk-topics.js), not a fixed 5
const rings = new Map();

function key(d) { return String(d || '').toLowerCase().replace(/-bench$/, ''); }

export function rememberTurn(deviceId, turn) {
  const k = key(deviceId);
  const list = rings.get(k) || [];
  list.push(turn);
  while (list.length > RING) list.shift();
  rings.set(k, list);
  if (rings.size > 50) rings.delete(rings.keys().next().value);
}

/** The last n turns on a device, oldest first: {at, he_said, pan_said, path, model, total_ms, reason}. */
export function lastTurns(deviceId, n = 5, now = Date.now()) {
  const k = key(deviceId);
  let list = k && rings.get(k) ? rings.get(k) : null;
  if (!list) list = [...rings.values()].flat().sort((a, b) => a.at - b.at);
  if (list.length) return list.filter((t) => now - t.at < 30 * 60_000).slice(-n);
  return bookTurns(deviceId, n, now);
}

/**
 * The turns a report carries (talk-topics.js turnsForReport): the current topic, or the whole talk
 * when his words ask for everything. Each turn says its topic. After a Craft swap the ring is empty
 * and the turn book stands in, without topics.
 */
export function reportTurns(deviceId, words = '', now = Date.now()) {
  const k = key(deviceId);
  let list = k && rings.get(k) ? rings.get(k) : null;
  if (!list) list = [...rings.values()].flat().sort((a, b) => a.at - b.at);
  if (!list.length) return bookTurns(deviceId, 15, now);
  return turnsForReport(list, words, { max: 40, now }).map((t) => ({ ...t, topic: t.topic?.label || null, topic_id: t.topic?.id || null }));
}

function bookTurns(deviceId, n, now) {
  try {
    const rows = all('SELECT at, text, seen, did FROM situation_turns WHERE at >= :t ORDER BY at DESC LIMIT 40', { ':t': now - 30 * 60_000 });
    const out = [];
    for (const r of rows) {
      let seen = {}, did = {};
      try { seen = JSON.parse(r.seen || '{}'); did = JSON.parse(r.did || '{}'); } catch {}
      if (deviceId && seen.device && key(seen.device) !== key(deviceId)) continue;
      out.push({ at: r.at, he_said: String(r.text || '').slice(0, 400), pan_said: String(did.response || ''), path: null, model: null, total_ms: null, reason: did.reason || null });
      if (out.length >= n) break;
    }
    return out.reverse();
  } catch { return []; }
}

// ── Complaints ─────────────────────────────────────────────────────────────────────────────────

const COMPLAINTS = [
  ['wrong', /^\W*(?:no+[,.!\s]+)?(?:that'?s|that is|this is|you'?re|you are|it'?s|that was|your answer (?:is|was))\s+(?:(?:so|completely|totally|just|all|still)\s+)?(?:wrong|not right|not true|not correct|incorrect|nonsense|not what i (?:asked|said|meant))\b/i],
  ['wrong', /^\W*(?:wrong|incorrect|nope,? (?:that'?s )?wrong)\W*$/i],
  ['wrong', /^\W*(?:no[,.!\s]+)?(?:that|this|it) (?:doesn'?t|does not|didn'?t|did not) make (?:any )?sense\b/i],
  ['wrong', /\b(?:that'?s|that is|that was) not what i (?:asked|said|meant)\b|\byou (?:misheard|heard me wrong|got (?:it|that|me) wrong|misunderstood)\b|^\W*i (?:didn'?t|did not|never) say that\b/i],
  ['no_answer', /\b(?:you|pan) (?:didn'?t|did not|never|don'?t) (?:answer|respond|reply|say anything)(?:\s+(?:me|my question|that|the question|it|at all|again))*\s*(?:[.!?,]|$)|\bwhy (?:didn'?t|don'?t|won'?t) you (?:answer|respond|reply|say anything)\b|\byou(?:'re| are) not (?:answering|listening|responding)\b|\byou keep ignoring me\b|\bwhy are you ignoring me\b/i],
  ['slow', /\b(?:that|it|this|you|pan) took (?:forever|ages|so long|too long|way too long|a long time|for ever)(?:\s+(?:to (?:answer|reply|respond|think|start|get back)|again|man|dude|pan))*\s*(?:[.!?,]|$)|\btook you long enough\b|\byou(?:'re| are) (?:so |too |really |very |way too )?slow\b|\bwhy (?:are you|is (?:pan|this|it)) (?:so |this )?slow\b|\bpan is (?:so |too |really |very )?slow\b|\byou(?:'re| are) (?:taking|thinking) (?:forever|too long|so long)\b/i],
  ['rude', /\byou (?:suck|stink)\b|\byou(?:'re| are) (?:so |really |completely |totally )?(?:useless|stupid|dumb|broken|hopeless|an idiot)\b|\b(?:that|this) (?:was|is) (?:a )?useless (?:answer|reply)\b|^\W*useless\W*$/i],
  ['misread', /\b(?:it|you|pan) keeps? (?:thinking|assuming|saying) (?:that )?i'?m (?:talking|speaking) to (?:claude|someone else|somebody else|the computer)\b|\bi (?:was|am|'m) (?:talking|speaking) to you\b|\bi wasn'?t (?:talking|speaking) to (?:claude|the computer)\b/i],
  ['broken', /^\W*(?:no[,.!\s]+)?(?:that|it) (?:didn'?t|did not|doesn'?t|does not) work\W*$|\byou(?:'re| are) not working\b|\bpan(?:'s| is) (?:not working|broken)\b/i],
];
// Talk about someone else's words or another thing: not about ΠAN.
const NOT_ABOUT_PAN = /\b(?:he|she|they|my \w+|the \w+|someone|somebody|people) (?:said|says|told|thinks?)\b|\b(?:claude|google|siri|alexa|chat ?gpt|gemini)\b(?!.*\bpan\b)/i;

/**
 * Pure: is the line a complaint about ΠAN's last turn? Returns the kind ('wrong', 'no_answer',
 * 'slow', 'rude', 'misread', 'broken') or null. Context comes from the caller (complaintTurn).
 */
export function complaintOf(text) {
  const t = String(text || '').trim();
  if (!t || t.split(/\s+/).length > 25) return null;
  const misread = COMPLAINTS.find(([k]) => k === 'misread')[1].test(t);
  if (!misread && NOT_ABOUT_PAN.test(t)) return null;
  for (const [k, re] of COMPLAINTS) if (re.test(t)) return k;
  return null;
}

// ── By meaning (Dec 2) ───────────────────────────────────────────────────────────────────────
// The patterns above are English and exact: "your replies take forever" and "your whole project
// aspect is not working" (Dec 1) filed nothing, and nothing in Greek or Japanese ever could. Now
// the line's embedding is compared with labelled lines (complaint-labels.json: made-up complaints
// of each kind in 15 languages and slang, and near misses: slow traffic, a waiter who got it wrong,
// another app failing, ΠAN doing well). The patterns only stand in while the labels are not ready
// or the embedder is down. The line is already embedded by the turn's own checks (lineVector).
// Held out bench, Dec 2 (426 made-up complaints in 15 languages, 179 near misses): caught 215
// (the patterns 4), near misses called a complaint 3; of his own 244 real lines 22 would file, most
// of them real complaints ("why did that take twenty seconds", "you keep hearing yourself").
const HERE = dirname(fileURLToPath(import.meta.url));
const COMPLAINT_LABELS = labelSet('complaint-label', [join(HERE, 'complaint-labels.json'), join(HERE, 'stakes-more.json')],
  { wrong: 'wrong', no_answer: 'no_answer', slow: 'slow', rude: 'rude', misread: 'misread', broken: 'broken', other: 'other' });
export const COMPLAINT_BAR = { at: 0.55, over: 0.05 };
setTimeout(() => { COMPLAINT_LABELS.prepare(); }, 90_000).unref?.();

/** The complaint kind from class scores [{ cls, s }] best first, or null. Pure. */
export function complaintFromScores(classes, bar = COMPLAINT_BAR) {
  const top = classes?.[0];
  if (!top || top.cls === 'other') return null;
  const other = classes.find((x) => x.cls === 'other')?.s ?? 0;
  return top.s >= bar.at && top.s - other >= bar.over ? top.cls : null;
}

/**
 * Pure: the parts of a line read for a complaint. A line of up to 300 characters is read whole;
 * a longer one by its sentences, and a long run with no stops (the car's own words have none) in
 * windows of 30 words. Until Dec 6 a line over 300 characters was never read: in the car both his
 * long lines about faults (noise lines in the chat; a setting meant to switch on by itself, said
 * inside praise) filed nothing. At most 8 parts, each of 4 words or more.
 */
export const PIECE_MAX = 300;
export function complaintPieces(text, { max = 8 } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  if (t.length <= PIECE_MAX) return [t];
  const words = (s) => s.split(' ').filter(Boolean);
  const out = [];
  for (const s of t.split(/(?<=[.!?。！？;])\s*/u).map((x) => x.trim()).filter(Boolean)) {
    if (s.length <= PIECE_MAX) { if (words(s).length >= 4) out.push(s); continue; }
    const w = words(s);
    for (let i = 0; i < w.length; i += 20) { const p = w.slice(i, i + 30).join(' '); if (words(p).length >= 4) out.push(p); if (i + 30 >= w.length) break; }
  }
  return out.slice(0, max);
}

/** Pure: the kind found over a line's parts' class scores (each [{ cls, s }]), the surest first. */
export function complaintOverPieces(scoresList, bar = COMPLAINT_BAR) {
  let best = null;
  for (const sc of scoresList || []) {
    const k = complaintFromScores(sc, bar);
    if (k && (!best || sc[0].s > best.s)) best = { k, s: sc[0].s };
  }
  return best?.k || null;
}

/** Is the line a complaint about ΠAN, by meaning; the patterns when meaning cannot be read. */
export async function complaintFind(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const pieces = complaintPieces(t);
  const refs = COMPLAINT_LABELS.refs();
  if (!refs) return pieces.map(complaintOf).find(Boolean) || null;
  const vs = await Promise.all(pieces.map((p) => lineVector(p)));
  if (vs.some((v) => !v)) return pieces.map(complaintOf).find(Boolean) || null;
  return complaintOverPieces(vs.map((v) => classScores(v, refs, { cos: cosineSimilarity })));
}

// A rule decided the line was not his to ΠAN: no complaint can come from it.
const NOT_HIS = new Set(['dictating', 'other_voice', 'named_other', 'music_playing', 'other_assistant', 'pan_own_voice', 'pan_echo', 'long_line_room']);

/**
 * Pure: should this turn file a complaint? text = his line, result = the turn's done result,
 * sincePanMs = how long ago ΠAN last spoke on that device (null = not known), prevSpokeAt = when
 * ΠAN's last spoken turn ended (from the ring). ΠAN must have spoken in the last 2 minutes.
 */
export function complaintTurn({ text, result = {}, sincePanMs = null, prevSpokeAt = null, now = Date.now(), kind: found }) {
  const kind = found === undefined ? complaintOf(text) : found;
  if (!kind) return null;
  if (NOT_HIS.has(result?.reason) || result?.to_claude) return null;
  const recent = (Number.isFinite(sincePanMs) && sincePanMs < 120_000) || (Number.isFinite(prevSpokeAt) && now - prevSpokeAt < 120_000);
  return recent ? kind : null;
}

const AUTO_MS = 3 * 60_000;
let lastAuto = null;   // { id, at }

/** Tests: forget the last auto report. */
export function _resetAuto() { lastAuto = null; }

/** File (or merge into the open one) a complaint. Returns the report id or null. */
export function fileComplaint({ text, kind, deviceId, turns, now = Date.now() }) {
  const words = String(text || '').trim();
  if (lastAuto && now - lastAuto.at < AUTO_MS) {
    const row = getReport(lastAuto.id);
    // One already passed to the ΠAN thread (report-thread.js) is not added to: the new line is its own report.
    if (row && !row.sent_at) {
      const merged = `${row.his_words || ''} / ${words}`.slice(0, 2000);
      updateReport(row.id, { his_words: merged, turns, last_at: now, times: (row.times || 1) + 1, diagnosis: null, diagnosis_model: null, diagnosis_at: null });
      console.log(`[his-reports] complaint (${kind}) merged into #${row.id}`);
      return row.id;
    }
  }
  const id = addReport({ kind: 'complaint', words, turns, device: deviceId, now });
  if (id) { lastAuto = { id, at: now }; console.log(`[his-reports] complaint (${kind}) filed as #${id}`); }
  return id;
}

/**
 * After every real voice turn (routes/api.js, once the reply has gone out): keep the turn for the
 * next report, and file a complaint when the line is one. Never throws, never waits on a model
 * (only on the line's embedding, after the reply). Resolves to the report id or null.
 */
export async function afterTurn({ text, result = {}, deviceId = null, sincePanMs = null, turnId = null, now = Date.now() }) {
  try {
    const timing = result?.timing || {};
    const said = String(result?.response || '').trim();
    const spoke = !!said && !said.startsWith('[') && !['ambient', 'cancelled'].includes(result?.intent);
    const prior = rings.get(key(deviceId)) || [];
    const prevSpokeAt = [...prior].reverse().find((t) => t.pan_said)?.at ?? null;
    const before = turnsForReport(prior, '', { max: 15, now });
    const turn = { at: now, he_said: String(text || '').slice(0, 400), pan_said: spoke ? said.slice(0, 400) : '',
      path: timing.path || null, model: timing.model || null, total_ms: Number.isFinite(timing.total_ms) ? timing.total_ms : null,
      reason: result?.reason || null, topic: currentTopic(deviceId),
      // What the diagnosis could not see (ΠAN report 187, Dec 10: it called a real web search a
      // made-up action, and missed that the answer's end went to the screen unsaid).
      tools: turnId ? (globalThis.__panToolsUsedIn?.(turnId) || []).map((x) => x.tool) : [],
      cut: turnId ? turnRestSeen(turnId) : null };
    rememberTurn(deviceId, turn);
    // The turn's topic (talk-topics.js), in the background: until it is known the turn carries the
    // topic it most likely continues.
    if (String(text || '').trim()) markTopic(deviceId, text, { turnId, at: now, his: !NOT_HIS.has(result?.reason) && !result?.to_claude }).then((t) => { if (t) turn.topic = { id: t.id, label: t.label }; }).catch(() => {});
    if (result?.saved) return null;   // his own note or report: already kept
    // Only a line that could be one is embedded: ΠAN spoke in the last 2 minutes and a rule did
    // not take the line from him.
    if (!complaintTurn({ text, result, sincePanMs, prevSpokeAt, now, kind: 'maybe' })) return null;
    const kind = complaintTurn({ text, result, sincePanMs, prevSpokeAt, now, kind: await complaintFind(text) });
    if (!kind) return null;
    const id = fileComplaint({ text, kind, deviceId, turns: before.length ? before : reportTurns(deviceId, '', now), now });
    if (id) diagnoseLater(id);
    return id;
  } catch (e) { console.warn('[his-reports] after the turn:', e.message); return null; }
}

/** The app's Settings > Send a report (POST /api/v1/reports). Returns the id. */
export function appReport({ text, appVersion = null, device = null, now = Date.now() }) {
  const words = String(text || '').trim();
  if (!words) throw new Error('text is empty');
  const id = addReport({ kind: 'app', words, turns: reportTurns(device, words, now), device, appVersion, now });
  if (id) diagnoseLater(id);
  return id;
}

// ── The diagnosis ──────────────────────────────────────────────────────────────────────────────

/** His own Claude, never an outside API: the smart model when it is Claude, else Claude itself. */
async function diagnosisModel() {
  const { smartModel, DEFAULT_SMART_MODEL } = await import('./smart-model-pick.js');
  const m = smartModel();
  return /^(?:anthropic:|claude-)/.test(m) ? m : DEFAULT_SMART_MODEL;
}

/** Pure: the prompt, anonymized. Made up turns in tests; his real ones only on his hub. */
export function diagnosisPrompt(report) {
  const turns = (report.turns || []).map((t, i) => [
    `Turn ${i + 1}${t.at ? ` (${Math.round(((report.last_at || Date.now()) - t.at) / 1000)} s before the report)` : ''}${t.topic ? `, topic: ${typeof t.topic === 'string' ? t.topic : t.topic.label}` : ''}:`,
    `  He said: ${t.he_said || '(nothing heard)'}`,
    `  PAN said: ${t.pan_said || `(nothing${t.reason ? `, kept quiet: ${t.reason}` : ''})`}`,
    `  Path: ${t.path || 'unknown'}; model: ${t.model || 'unknown'}; whole turn: ${Number.isFinite(t.total_ms) ? `${(t.total_ms / 1000).toFixed(1)} s` : 'unknown'}`,
    t.tools?.length ? `  Tools the model really used this turn: ${t.tools.join(', ')}` : '',
    t.cut?.screen_chars ? `  Only part was said aloud: ${t.cut.said_chars} chars said, ${t.cut.screen_chars} chars ${t.cut.shown ? 'put on his screen' : 'not said'}` : '',
  ].filter(Boolean).join('\n')).join('\n');
  const how = { his_report: 'He asked PAN by voice to file this report', complaint: 'PAN filed this itself because he complained', app: 'He sent this from the app' }[report.kind] || 'A report';
  const text = [
    'You are diagnosing a fault in PAN, a personal voice assistant: a phone app that sends what it hears to a hub, which picks a path (quick rules in code, a small voice model, a bigger hub model, a cloud model) and answers.',
    `${how}. His words: "${report.his_words || ''}"`,
    turns ? `The last turns before it, oldest first:\n${turns}` : 'No turns were kept before it.',
    'Write at most 90 words, plain text, three short lines:',
    'What went wrong: ...',
    'Likely cause: ... (in PAN\'s terms, one of: heard wrong, not for PAN (it stayed quiet), dropped as dictation, wrong path, slow model, model failed, made-up action (said it did something no code did), wrong answer, other)',
    'Fix: ... (one concrete change a developer could make)',
    'If the turns do not show the problem, say so.',
  ].join('\n\n');
  return anonymizeForAI(text);
}

const running = new Map();   // id -> { again }
let defaultAsk = null;        // tests: a stand in for the model call

/** Tests: every diagnosis goes to this function in place of a model. */
export function _setAsk(fn) { defaultAsk = fn; }

/** Run the diagnosis for a report in the background (never on the turn's time). */
export function diagnoseLater(id, opts = {}) {
  if (isBench() || !id) return;
  setTimeout(() => { diagnose(id, opts).catch((e) => console.warn(`[his-reports] diagnosis #${id} failed: ${e.message}`)); }, opts.delayMs ?? 1500);
}

/**
 * Diagnose one report and keep the answer on it. ask(prompt, {model}) is the model call (tests
 * pass their own). Returns the diagnosis or null.
 */
export async function diagnose(id, { ask = null } = {}) {
  const busy = running.get(id);
  if (busy) { busy.again = true; return null; }
  running.set(id, { again: false });
  try {
    for (let round = 0; round < 3; round++) {
      const report = getReport(id);
      if (!report) return null;
      const model = await diagnosisModel();
      const prompt = diagnosisPrompt(report);
      const call = ask || defaultAsk || (async (p, o) => {
        const { askAI } = await import('./llm.js');
        // Already anonymized above; his own Claude login (llm.js 'anthropic:' / claude- -> claude -p).
        return askAI(p, { model: o.model, timeout: 180_000, maxTokens: 400, caller: 'his-report-diagnosis', _skipAnonymize: true });
      });
      const out = String(await call(prompt, { model }) || '').trim().slice(0, 1500);
      const state = running.get(id);
      if (state?.again) { state.again = false; continue; }   // merged while it ran: read it again
      if (!out) return null;
      updateReport(id, { diagnosis: out, diagnosis_model: model, diagnosis_at: Date.now() });
      console.log(`[his-reports] diagnosis for #${id} kept (${model})`);
      return out;
    }
    return null;
  } finally { running.delete(id); }
}

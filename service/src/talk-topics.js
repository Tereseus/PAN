// Every turn is marked with the topic of the talk it belongs to (the owner, Nov 28: a report kept a
// fixed 5 turns; "it should be a dynamic number ... based on what topic you're still on, and
// having that topic be marked in every single one of the replies, and my own messages").
//
// After each real turn (his-reports.js afterTurn, in the background, so no reply waits), his line
// is embedded with the hub's embedding model and compared with the current topic:
// - the same topic when it is close in meaning to the last line or to the topic as a whole
//   (cosine 0.42 or more; on the hub, lines on one topic scored 0.45 to 0.78 and a change of topic
//   0.14 to 0.25, Nov 28), or it is a short follow up ("why?", "is that a good day for it?");
// - a new topic after 10 minutes of quiet, or when the meaning moves away.
// The mark goes on the turn (the ring in his-reports.js) and into the voice timing file (stage
// 'topic'), so the app and the reports can show and use it. A report takes the whole current
// topic, or the whole talk when he says "everything".
import { embedQuery, cosineSimilarity } from './memory/embeddings.js';
import { recordTiming } from './voice-timing.js';
import { keepTopic, relatedPast, noteCouldAdd } from './past-topics.js';

export const TOPIC_GAP_MS = 10 * 60_000;
export const SAME_TOPIC = 0.42;

const STOP = new Set(('a an the and or but so if then than that this these those it its it\'s is are was were be been being am do does did done to of in on at by for with from about as into over under up down out off ' +
  'i me my mine you your yours he him his she her they them their we us our what which who whom whose when where why how can could would should will shall may might must ' +
  'not no yes just really very too also well okay ok hey hi hello pan pam please like um uh oh any some there here now today tell know think want get got go going ' +
  'make made say said one thing things way much many more most all every something anything good best time').split(' '));

/** A short name for a topic from the line that started it: "next full moon", "fishing season". */
export function topicLabel(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w.length > 2 && !STOP.has(w));
  const seen = [];
  for (const w of words) if (!seen.includes(w)) seen.push(w);
  return seen.slice(0, 3).join(' ') || 'talk';
}

const FOLLOW = /^(?:(?:and|but|so|then|okay|ok|well|hmm|wait|really|why|how come|what about|how about|is that|was that|does that|did that|is it|was it|that|this|it|those|they|he|she|which|then what)\b)/i;
/** A line that only makes sense with the one before: short, or opening with a word that points back. */
export function followsByForm(text) {
  const t = String(text || '').trim().replace(/^(?:hey|hi|okay|ok)?[\s,]*(?:pan|pam)[\s,]+/i, '');
  return t.split(/\s+/).filter(Boolean).length <= 4 || FOLLOW.test(t);
}

/**
 * Pure: is the new line on the current topic? prev: { centroid, lastVec, lastAt } or null.
 * vec may be null (no embedding): then only the gap and the line's form decide.
 */
export function sameTopic(prev, vec, text, at) {
  if (!prev || at - prev.lastAt > TOPIC_GAP_MS) return false;
  if (followsByForm(text)) return true;
  if (!vec) return true;   // nothing to compare with: a talk without a gap stays one topic
  const toLast = prev.lastVec ? cosineSimilarity(vec, prev.lastVec) : 0;
  const toAll = prev.centroid ? cosineSimilarity(vec, prev.centroid) : 0;
  return Math.max(toLast, toAll) >= SAME_TOPIC;
}

const state = new Map();   // device -> { id, label, centroid, n, lastVec, lastAt }
const key = (d) => String(d || '').toLowerCase().replace(/-bench$/, '');

/** The topic his device is on now: { id, label } or null. */
export function currentTopic(deviceId) {
  const s = state.get(key(deviceId));
  return s ? { id: s.id, label: s.label } : null;
}

/**
 * Marks one turn. Returns { id, label, new } and never throws. embedFn is for tests.
 */
export async function markTopic(deviceId, text, { turnId = null, at = Date.now(), embedFn = embedQuery, his = true } = {}) {
  const k = key(deviceId);
  try {
    const words = String(text || '').trim();
    if (!words) return currentTopic(deviceId);
    let vec = null;
    try { vec = await embedFn(words, 1500); } catch {}
    const prev = state.get(k) || null;
    let s;
    if (sameTopic(prev, vec, words, at)) {
      s = prev;
      if (vec) {
        if (!s.centroid) s.centroid = Float32Array.from(vec);
        else for (let i = 0; i < s.centroid.length; i++) s.centroid[i] = (s.centroid[i] * s.n + vec[i]) / (s.n + 1);
      }
      s.n += 1;
      // A topic started by a follow up word ("why?") gets the first real line's name.
      if (s.label === 'talk' && topicLabel(words) !== 'talk') s.label = topicLabel(words);
    } else {
      s = { id: `t${at.toString(36)}`, label: topicLabel(words), centroid: vec ? Float32Array.from(vec) : null, n: 1, isNew: true, start: at, lines: [] };
      // The topic that ended is kept (past-topics.js), to be found again on another day.
      if (prev) keepTopic({ ...prev, end: prev.lastAt });
    }
    if (his && s.lines && s.lines.length < 3) s.lines.push(words.slice(0, 200));
    s.lastVec = vec || s.lastVec;
    s.lastAt = at;
    state.set(k, s);
    if (state.size > 50) state.delete(state.keys().next().value);
    const isNew = s.isNew === true; delete s.isNew;
    // His first lines on a new topic: what ΠAN could add from a past talk on it (shown only, 434).
    if (his && s.centroid && s.n <= 3 && !s.found) {
      const past = relatedPast(s.centroid, { now: at, exceptId: s.id });
      if (past) { s.found = true; noteCouldAdd({ line: words, topicId: s.id, past, at }); }
    }
    if (turnId) { try { recordTiming({ turn: turnId, device: deviceId, stage: 'topic', topic: s.id, label: s.label, new: isNew || undefined }); } catch {} }
    return { id: s.id, label: s.label, new: isNew };
  } catch (e) {
    console.warn('[talk-topics]', e.message);
    return currentTopic(deviceId);
  }
}

// "Everything we just talked about", "the whole conversation": the whole talk, not one topic.
export const WHOLE_TALK = /\b(?:everything|all (?:of )?(?:it|this|that|we (?:said|talked about))|(?:the )?whole (?:talk|conversation|chat|thing)|this (?:whole )?conversation|today'?s talk)\b/i;

/**
 * The turns a report should carry, oldest first, from a list of turns (the ring): the whole talk
 * since the last 10 minute gap when his words ask for everything, else every turn of the current
 * topic. Turns without a mark (the topic was not ready) count as the topic of the turn before.
 */
export function turnsForReport(turns, words = '', { max = 40, now = Date.now() } = {}) {
  const list = (turns || []).filter((t) => t && now - t.at < 3 * 3600_000);
  if (!list.length) return [];
  // The talk: back from the end until a gap of 10 minutes.
  let start = list.length - 1;
  while (start > 0 && list[start].at - list[start - 1].at <= TOPIC_GAP_MS) start--;
  const talk = list.slice(start);
  if (WHOLE_TALK.test(String(words || ''))) return talk.slice(-max);
  let topic = null;
  for (let i = talk.length - 1; i >= 0 && !topic; i--) topic = talk[i].topic?.id || null;
  if (!topic) return talk.slice(-Math.min(max, 15));
  const out = [];
  let inTopic = false;
  for (let i = talk.length - 1; i >= 0; i--) {
    const id = talk[i].topic?.id;
    if (id === topic) inTopic = true;
    else if (id && inTopic) break;   // an older topic: stop
    if (inTopic || !id) out.push(talk[i]);
  }
  return out.reverse().slice(-max);
}

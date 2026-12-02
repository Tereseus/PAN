// Past talks, and what ΠAN could add from them (board 434, Dec 2).
//
// When a talk topic ends (talk-topics.js starts a new one), it is kept here: his first lines on it,
// when, and the topic's meaning (the mean of his lines' embeddings, already made for the topic
// mark, so nothing extra is embedded). When he starts a new topic, its meaning is compared with the
// kept ones; a close one from at least 6 hours before is "something ΠAN could add": "last time on
// this, Nov 28, you said ...". Any language, by meaning, no word lists.
//
// For now this is only shown (the app's Hub screen, "What ΠAN could add"), never said: the owner
// decides from what it finds whether ΠAN should say it. Kept in <data>/past-topics.json (his own
// lines, on his hub only), the last 400 topics.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getDataDir } from './platform.js';
import { cosineSimilarity } from './memory/embeddings.js';

export const KEEP_MAX = 400;
export const MIN_AGE_MS = 6 * 3600_000;
// Cosine of a new topic's first lines to a kept topic's meaning. Lines on one topic in one talk
// scored 0.45 to 0.78 on the hub (Nov 28), a change of topic 0.14 to 0.25: across days the same
// subject has to be clearly close. Every find is logged with its score to set this from real use.
export const RELATED_BAR = 0.62;

const file = () => join(getDataDir(), 'past-topics.json');
let kept = null;   // [{ id, first, lines, n, start, end, v: Float32Array }]
const could = [];  // the last finds, newest first

const toB64 = (v) => Buffer.from(Float32Array.from(v).buffer).toString('base64');
const fromB64 = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };

function load() {
  if (kept) return kept;
  kept = [];
  try {
    if (existsSync(file())) kept = JSON.parse(readFileSync(file(), 'utf8')).map((t) => ({ ...t, v: fromB64(t.v) }));
  } catch (e) { console.warn('[past-topics] read:', e.message); kept = []; }
  return kept;
}

function save() {
  try { writeFileSync(file(), JSON.stringify(kept.map((t) => ({ ...t, v: toB64(t.v) })))); }
  catch (e) { console.warn('[past-topics] write:', e.message); }
}

/** Keep a topic that ended. topic: { id, centroid, n, lines, start, end }. Only his own lines count. */
export function keepTopic(topic) {
  if (!topic?.centroid || !topic.lines?.length) return false;
  const list = load();
  if (list.some((t) => t.id === topic.id)) return false;
  list.push({ id: topic.id, first: topic.lines[0], lines: topic.lines.slice(0, 3), n: topic.n, start: topic.start, end: topic.end, v: Float32Array.from(topic.centroid) });
  if (list.length > KEEP_MAX) list.splice(0, list.length - KEEP_MAX);
  save();
  return true;
}

/** Pure over the kept list: the closest past topic at least minAge old, or null. */
export function relatedPast(vec, { now = Date.now(), bar = RELATED_BAR, minAge = MIN_AGE_MS, exceptId = null } = {}) {
  if (!vec) return null;
  let best = null;
  for (const t of load()) {
    if (t.id === exceptId || now - (t.end || t.start || 0) < minAge) continue;
    const s = cosineSimilarity(vec, t.v);
    if (!best || s > best.s) best = { t, s };
  }
  if (!best) return null;
  const hit = { id: best.t.id, first: best.t.first, lines: best.t.lines, at: best.t.end || best.t.start, score: Math.round(best.s * 1000) / 1000 };
  console.log(`[past-topics] closest past topic ${hit.id} at ${hit.score} (bar ${bar})`);
  return best.s >= bar ? hit : null;
}

/** Note a find for the Hub screen. */
export function noteCouldAdd({ line, topicId, past, at = Date.now() }) {
  if (could.some((c) => c.topic_id === topicId)) return;
  could.unshift({ at, topic_id: topicId, line: String(line || '').slice(0, 200), past });
  could.length = Math.min(could.length, 5);
}

/** The last finds, newest first: [{ at, topic_id, line, past: { first, lines, at, score } }]. */
export function couldAdd() { return could.slice(); }

/** Tests: forget everything in memory. */
export function _reset() { kept = null; could.length = 0; }

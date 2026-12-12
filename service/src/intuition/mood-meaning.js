// His mood from what his lines mean (board 1325, the owner Dec 7: "the mood always says frustrated,
// that needs to change significantly"). Before, reader.js read mood from a table of word patterns
// (fail, broken, not working, why does it ...), and most of what he says to ΠAN is a fault report
// while he tests it, so the reading sat on Frustrated. Now each line is compared with labelled lines
// (mood-labels.json: calm, frustrated, impatient, energized, tired, stressed, upset; a fault said
// plainly, an order or a correction is calm). No word list decides it.
//
// The snapshot is built without waiting (index.js buildSnapshot), so a line is read once in the
// background and kept: moodOf(text) gives the reading when it is ready, null until then (that line
// then counts for nothing, as a line with no cue did before). Held-out bench (evals/mood/mood_bench.mjs,
// the hub's embedder, K 5, Dec 7): 26 of 26 at a lead of 0.05; every plain fault report calm, every
// mood line ahead of calm by 0.057 or more, "the reading says I'm angry but I'm not" at 0.042 (calm).

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from '../meaning-gate.js';
import { classScores } from '../project-focus.js';
import { cosineSimilarity } from '../memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NAMES = ['calm', 'frustrated', 'impatient', 'energized', 'tired', 'stressed', 'upset'];
const MOODS = labelSet('mood-label', [join(HERE, 'mood-labels.json')], Object.fromEntries(NAMES.map((n) => [n, n])));

export const MOOD_K = 5;
// A mood other than calm counts only when it leads calm by this much (set from the bench).
export const MOOD_LEAD = 0.05;
const KEEP_MS = 30 * 60_000;
const KEEP_MAX = 400;
setTimeout(() => { MOODS.prepare(); }, 12_000).unref?.();

/** Pure: { label, lead } from class scores [{ cls, s }]: the top mood when it leads calm by the bar, else calm. */
export function moodFromScores(classes, lead = MOOD_LEAD) {
  const sorted = [...(classes || [])].sort((a, b) => b.s - a.s);
  const top = sorted[0];
  if (!top) return null;
  const calm = sorted.find((x) => x.cls === 'calm')?.s ?? 0;
  if (top.cls === 'calm' || top.s - calm < lead) return { label: 'calm', lead: 0 };
  return { label: top.cls, lead: Math.round((top.s - calm) * 1000) / 1000 };
}

const _read = new Map();   // text -> { at, mood: { label, lead } | null, pending }

async function readNow(t) {
  try {
    if (!MOODS.refs()) await MOODS.prepare();
    const refs = MOODS.refs();
    if (!refs) return null;
    const v = await lineVector(t, 4000);
    if (!v) return null;
    return moodFromScores(classScores(v, refs, { cos: cosineSimilarity, k: MOOD_K }));
  } catch { return null; }
}

/** The mood of one of his lines: { label, lead } once read, null until then. Starts the read. Never throws. */
export function moodOf(text) {
  const t = String(text || '').trim().slice(0, 400);
  if (!t) return null;
  const now = Date.now();
  const hit = _read.get(t);
  if (hit && now - hit.at < KEEP_MS) return hit.mood;
  const row = { at: now, mood: null };
  _read.set(t, row);
  if (_read.size > KEEP_MAX) _read.delete(_read.keys().next().value);
  readNow(t).then((m) => { row.mood = m; if (!m) _read.delete(t); });
  return null;
}

// Is he lost with ΠAN's last answer? (ΠAN report 119, Dec 7.) The router's old check (reader.js
// lostBy) is a word pattern and a frustration score; it missed two plain lines of being lost, so
// they went to the small voice model, which made something up, and a short "say again" right after
// got the confusing line again word for word.
//
// This reads the line by meaning: it is compared with labelled lines in six languages
// (lost-labels.json, 'lost' and 'other'). No word list decides it. A line that cannot be read in
// time counts as not lost, which is how it was before.
//
// Held-out bench (evals/lost/lost_bench.mjs, the hub's embedder, K=5, Dec 7): 12 of 12 made-up lost
// lines in five languages at 0.063 or more, 12 other lines at 0.049 or less. The bar sits between.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOST = labelSet('lost-label', [join(HERE, 'lost-labels.json')], { lost: 'lost', other: 'other' });

export const LOST_BAR = 0.06;
export const LOST_K = 5;
export const LOST_WAIT_MS = 900;
export const prepareLost = () => LOST.prepare();
setTimeout(() => { LOST.prepare(); }, 9_000).unref?.();

/** Pure: lost when it leads other by the bar. */
export function lostFromScores(classes, bar = LOST_BAR) {
  const lost = classes?.find((x) => x.cls === 'lost')?.s;
  const other = classes?.find((x) => x.cls === 'other')?.s;
  if (lost == null || other == null) return false;
  return lost - other >= bar;
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

// Being lost carries over from his last two lines only while this line still leans that way (report
// 119 follow-up, Dec 7): a plain order right after a lost line (a request to show a photo) was
// read as lost too, five lines in a row, the same earlier line scored again each turn. Made-up lines
// on the hub's embedder, K 5 (Dec 7): still lost 0.027 to 0.157 (lost minus other); orders -0.104
// to 0.012; new questions -0.254 to -0.001.
export const LOST_CARRY_BAR = 0.02;

// Each line is told once (board 1294, Dec 10). The same line is read beside the turn twice (the
// say again check and the reread) and again when a turn is begun over, so one lost line showed in
// the log two or three times with the same scores. That read like one score shared across different
// lines; it was not: the line vectors are kept per line (meaning-gate.js lineVector).
export const TELL_AGAIN_MS = 120_000;
const _told = new Map();

/** True the first time a line is told within TELL_AGAIN_MS; false for a repeat. */
export function firstTelling(text, now = Date.now(), told = _told) {
  const last = told.get(text);
  if (last != null && now - last < TELL_AGAIN_MS) return false;
  told.delete(text);
  told.set(text, now);
  if (told.size > 200) told.delete(told.keys().next().value);
  return true;
}

/** lost minus other for the line, or null when it cannot be read in time. Never throws. */
export async function lostMargin(text, { waitMs = LOST_WAIT_MS, quiet = false } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 400) return null;
    const t0 = Date.now();
    const vp = lineVector(t, 2000);
    let refs = LOST.refs();
    if (!refs) { await within(LOST.prepare(), waitMs); refs = LOST.refs(); }
    if (!refs) return null;
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return null;
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: LOST_K });
    const lost = classes.find((x) => x.cls === 'lost')?.s;
    const other = classes.find((x) => x.cls === 'other')?.s;
    if (lost == null || other == null) return null;
    if (!quiet && lostFromScores(classes) && firstTelling(t)) console.log(`[lost-ask] lost with the last answer (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}, margin ${(lost - other).toFixed(3)}: ${JSON.stringify(t.slice(0, 50))}`);
    return lost - other;
  } catch { return null; }
}

/** True when the line says he does not follow ΠAN's last answer. Never throws. */
export async function lostByMeaning(text, opts = {}) {
  const m = await lostMargin(text, opts);
  return m != null && m >= LOST_BAR;
}

/** Pure: lost now, from this line's margin and whether one of his last two lines was lost. */
export function lostNow(margin, earlierLost) {
  if (margin == null) return false;
  return margin >= LOST_BAR || (!!earlierLost && margin >= LOST_CARRY_BAR);
}

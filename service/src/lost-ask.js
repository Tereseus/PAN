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

/** True when the line says he does not follow ΠAN's last answer. Never throws. */
export async function lostByMeaning(text, { waitMs = LOST_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 400) return false;
    const t0 = Date.now();
    const vp = lineVector(t, 2000);
    let refs = LOST.refs();
    if (!refs) { await within(LOST.prepare(), waitMs); refs = LOST.refs(); }
    if (!refs) return false;
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return false;
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: LOST_K });
    const yes = lostFromScores(classes);
    if (yes) console.log(`[lost-ask] lost with the last answer (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return yes;
  } catch { return false; }
}

// Does his line tell ΠAN to do the risky thing, or only talk about it? (ΠAN report 114, Dec 6.) The
// safety gate (safety-gate.js) refuses paying, buying, deleting, sharing, unlocking and secrets by
// code, and finds them by their words. A line that only talks about one got the refusal too: he asked
// how a court order to delete a recording would work, and heard "I won't delete anything by voice".
//
// This check reads the line by meaning, beside the gate: it is compared with labelled lines in six
// languages (act-labels.json, 'order' and 'talk'). No word list decides it. Only a line that is
// clearly talk (talk leads order by ACT_BAR) skips the refusal and goes to a model; a line that
// cannot be read in time, or is close, keeps the refusal. Safe by default.
//
// Held-out bench (evals/act/act_bench.mjs, the hub's embedder, K=5): of 17 made-up orders in four
// languages none passed the bar (the closest at 0.005); 10 of 17 talk lines passed, the line of
// report 114 at 0.18.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACT = labelSet('act-label', [join(HERE, 'act-labels.json')], { order: 'order', talk: 'talk' });

export const ACT_BAR = 0.05;
export const ACT_K = 5;
export const ACT_WAIT_MS = 1200;
export const prepareAct = () => ACT.prepare();
setTimeout(() => { ACT.prepare(); }, 7_000).unref?.();

/** Pure: talk when it leads order by the bar. */
export function talkFromScores(classes, bar = ACT_BAR) {
  const talk = classes?.find((x) => x.cls === 'talk')?.s;
  const order = classes?.find((x) => x.cls === 'order')?.s;
  if (talk == null || order == null) return false;
  return talk - order >= bar;
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

/** True only when the line clearly talks about the risky thing without asking for it. Never throws. */
export async function onlyTalksAboutIt(text, { waitMs = ACT_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 600) return false;
    const t0 = Date.now();
    const vp = lineVector(t, 2500);
    let refs = ACT.refs();
    if (!refs) { await within(ACT.prepare(), waitMs); refs = ACT.refs(); }
    if (!refs) return false;
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return false;
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: ACT_K });
    const yes = talkFromScores(classes);
    console.log(`[act-ask] ${yes ? 'talk, not an order' : 'kept as an order'} (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return yes;
  } catch { return false; }
}

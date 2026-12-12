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
//
// Dec 8 (task 1282): a passing remark about his devices, with "paying" only as the reason in a side
// clause, scored order 0.51, talk 0.50 and was refused. The fix is in the labels, not the bar: near
// miss talk lines (a pay or delete word in a remark about his devices, plans or what already
// happened) and orders with the same casual fillers ("you know", "anyway"), so only the order or
// the remark decides. Close still refuses.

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

// Dec 10 (ΠAN reports 188 and 189): three of his lines in one talk about data dividends were refused
// as payments ("a researcher gets a fee", "you won't have to pay any money"). They scored order
// minus talk -0.017 to -0.028: talk, but inside the bar. Made-up orders scored -0.098 to 0.236, so no
// bar on this score alone parts them. Now only a clear order (order leads by ORDER_SURE) is refused
// by code; any other line the gate stopped goes to a model with its reply held whole and checked by
// code (router.js claimCheck, safety-gate.js guardReply), so no reply can agree to pay. A line that
// cannot be read in time is still refused.
export const ORDER_SURE = 0.03;
/** Pure: what a read says. 'talk' | 'close' | 'order'. */
export function actFromScores(classes, bar = ACT_BAR, sure = ORDER_SURE) {
  const talk = classes?.find((x) => x.cls === 'talk')?.s;
  const order = classes?.find((x) => x.cls === 'order')?.s;
  if (talk == null || order == null) return 'order';
  if (talk - order >= bar) return 'talk';
  return order - talk >= sure ? 'order' : 'close';
}

/** How the line reads: 'talk' | 'close' | 'order', or 'order' when it cannot be read in time. Never throws. */
export async function readAct(text, { waitMs = ACT_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t) return 'order';
    const t0 = Date.now();
    const vp = lineVector(t.slice(0, 1200), 2500);
    let refs = ACT.refs();
    if (!refs) { await within(ACT.prepare(), waitMs); refs = ACT.refs(); }
    if (!refs) return 'order';
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return 'order';
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: ACT_K });
    const how = actFromScores(classes);
    console.log(`[act-ask] ${how} (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return how;
  } catch { return 'order'; }
}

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

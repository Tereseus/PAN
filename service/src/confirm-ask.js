// Yes, no, or something else, after ΠAN asked "Shall I ...?" (the read-back, board 1296, Dec 7).
// Read by meaning against labelled made-up lines in six languages (confirm-labels.json). No word
// list decides it. A line that cannot be read in time is 'other': nothing is done on it.
//
// Held-out bench (the hub's embedder, 3 nearest, lead 0.03, Dec 7; a yes needs 0.06 since Dec 12): 7 of 8 yes lines, 7 of 8 no lines
// and 16 of 16 other lines (questions, requests, single words) read right; the two misses read as
// other, so nothing is done. No other line read as yes.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIRM = labelSet('confirm-label', [join(HERE, 'confirm-labels.json')], { yes: 'yes', no: 'no', other: 'other' });

export const CONFIRM_K = 3;
export const CONFIRM_LEAD = 0.03;
// A yes needs more: a missed yes only asks again, a false yes does the act. Report 221 (2026-12-12): a
// "no, show me the whole message first" read as yes by 0.04 and sent a Discord message. On the owner's
// 31 logged answers since Dec 7, with the lines added then: 13 of 15 yeses read as yes, no false yes
// (at 0.03 before: 14 of 15, and 7 false yeses).
export const CONFIRM_YES_LEAD = 0.06;
export const CONFIRM_WAIT_MS = 1200;
setTimeout(() => { CONFIRM.prepare(); }, 11_000).unref?.();

/** Pure: the class that leads by the bar, else 'other'. */
export function confirmFromScores(classes, lead = CONFIRM_LEAD, yesLead = CONFIRM_YES_LEAD) {
  const s = [...(classes || [])].sort((a, b) => b.s - a.s);
  if (s.length < 2) return 'other';
  return s[0].s - s[1].s >= (s[0].cls === 'yes' ? yesLead : lead) ? s[0].cls : 'other';
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

/** 'yes' | 'no' | 'other'. Never throws. */
export async function readConfirm(text, { waitMs = CONFIRM_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 200) return 'other';
    const t0 = Date.now();
    const vp = lineVector(t, 2000);
    let refs = CONFIRM.refs();
    if (!refs) { await within(CONFIRM.prepare(), waitMs); refs = CONFIRM.refs(); }
    if (!refs) return 'other';
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return 'other';
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: CONFIRM_K });
    const got = confirmFromScores(classes);
    console.log(`[read-back] his answer read as ${got} (${Date.now() - t0} ms): ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return got;
  } catch { return 'other'; }
}

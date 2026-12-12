// Was a line said over ΠAN meant for it? (board 1261, the owner Dec 9 2026). ΠAN stops when he says
// something meant for it; it keeps going for "mhm", other people, the TV or the radio. The phone holds
// ΠAN's voice when someone talks over it and, on three or more real words, asks the hub (POST
// /api/v1/voice/over). By meaning, against over-labels.json on the hub's embedder; when it cannot tell,
// it stops (today's behaviour). Stop words still stop at once on the phone, without asking.
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OVER = labelSet('over-label', [join(HERE, 'over-labels.json')], { pan: 'pan', other: 'other' });
export const OVER_K = 3;
// Bench Dec 9 (evals/over, 20 held-out lines in three languages): at 0.03, 19 of 20; every line meant
// for ΠAN stopped it; one shop announcement stopped it too (what happens today anyway).
export const OVER_LEAD = 0.03;
setTimeout(() => { OVER.prepare(); }, 19_000).unref?.();

/** Pure: keeps talking (false) only when "other" clearly wins. */
export function forPanFromScores(classes, lead = OVER_LEAD) {
  const s = Object.fromEntries((classes || []).map((c) => [c.cls, c.s]));
  if (!Number.isFinite(s.pan) || !Number.isFinite(s.other)) return true;
  return s.pan - s.other >= lead;
}

/** true: stop for it; false: keep talking. true when it cannot tell. Never throws. */
export async function overForPan(text, { waitMs = 600 } = {}) {
  try {
    const t = String(text || '').trim().slice(0, 300);
    if (!t) return true;
    if (!OVER.refs()) await OVER.prepare();
    const refs = OVER.refs();
    if (!refs) return true;
    const v = await lineVector(t, waitMs);
    if (!v) return true;
    return forPanFromScores(classScores(v, refs, { cos: cosineSimilarity, k: OVER_K }));
  } catch { return true; }
}

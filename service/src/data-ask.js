// Does a line that came with live data want only today's data? (board 1314, Dec 8 2026)
//
// A line with live data (the weather now, a price now) goes to a short prompt that holds only that
// data (router.js toolPrompt, kind DATA). A line that needs more than today (did winter come early,
// is this normal, last year's rain) got "I don't know that" from it, since that prompt has no web
// lookup: in the car on Dec 7 ΠAN first agreed with his claim and then said it could not check.
// Such a line now takes the world path, which looks it up. By meaning, never a word list: the hub's
// embedder against data-labels.json, the same way as phone-use.js.
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASKS = labelSet('data-label', [join(HERE, 'data-labels.json')], { now: 'now', beyond: 'beyond' });
export const DATA_K = 3;
export const BEYOND_LEAD = 0.02;   // the world path only when "beyond" clearly leads "now"
setTimeout(() => { ASKS.prepare(); }, 17_000).unref?.();

/** Pure: true when "beyond" leads "now" by the lead. classes: [{ cls, s }]. */
export function beyondFromScores(classes, lead = BEYOND_LEAD) {
  const s = Object.fromEntries((classes || []).map((c) => [c.cls, c.s]));
  return Number.isFinite(s.beyond) && Number.isFinite(s.now) && s.beyond - s.now >= lead;
}

/** Does this line need more than today's live data? false when it cannot tell. Never throws. */
export async function wantsBeyondData(text) {
  const t = String(text || '').trim().slice(0, 300);
  if (!t) return false;
  try {
    if (!ASKS.refs()) await ASKS.prepare();
    const refs = ASKS.refs();
    if (!refs) return false;
    const v = await lineVector(t, 2500);
    if (!v) return false;
    return beyondFromScores(classScores(v, refs, { cos: cosineSimilarity, k: DATA_K }));
  } catch { return false; }
}

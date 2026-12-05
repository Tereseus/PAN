// Whether a line asks ΠAN to hold the floor, by meaning (board 1226). The reply prompts let the
// smart model answer [WAIT] (reply-size.js), but on "Send everything" the hub's voice model keeps
// short talk for itself, and on Dec 4 it answered his "just keep waiting" lines itself, one after
// another. So every line of his is also compared, beside the turn, with labelled lines in many
// languages (hold-labels.json; the private-labels.json lines count as other). Nothing waits for it:
// when it says hold, the floor is held from his next line on (floor-hold.js), and the voice model's
// own short reply to this line stands as the acknowledgement.
//
// No word list decides it. When the line cannot be read (the embedder is down, the labels are not
// ready) it is not a hold.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOLD = labelSet('hold-label', [join(HERE, 'hold-labels.json'), join(HERE, 'private-labels.json')],
  { hold: 'hold', near: 'other', his: 'other', world: 'other', talk: 'other' });

// How far 'hold' must beat everything else. Held-out bench (evals/hold/hold_bench.mjs), see FEATURES.
export const HOLD_BAR = 0.03;
export const prepareHold = () => HOLD.prepare();
setTimeout(() => { HOLD.prepare(); }, 120_000).unref?.();

/** Pure: hold when 'hold' leads everything else by the bar. */
export function holdFromScores(classes, bar = HOLD_BAR) {
  const hold = classes?.find((x) => x.cls === 'hold')?.s;
  const other = classes?.find((x) => x.cls === 'other')?.s;
  if (hold == null || other == null) return false;
  return hold - other >= bar;
}

/** Whether his line asks ΠAN to hold the floor. False when it cannot be read. Never throws. */
export async function asksToHold(text) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 600) return false;
    const refs = HOLD.refs();
    if (!refs) { HOLD.prepare(); return false; }
    const v = await lineVector(t, 2500);
    if (!v) return false;
    const classes = classScores(v, refs, { cos: cosineSimilarity });
    const yes = holdFromScores(classes);
    if (yes) console.log(`[floor-hold] the line asks to hold the floor: ${classes.map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
    return yes;
  } catch { return false; }
}

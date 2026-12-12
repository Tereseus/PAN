// Is a short line a whole thought, or the opening of one that stops before its thought is said?
// (board 1310, car Dec 7.) On a car's mobile data the phone's ear commits on the first gap; the line
// came in cut and ΠAN answered the piece. A piece that is only the opening of a line now waits for
// the rest: the turn ends saying so (reason 'fragment_wait'), the app keeps the line open, and his
// next words join it (TurnRules.waitsForMore). Nothing is lost: if no more comes, nothing was asked.
//
// Read by meaning: the line is compared with labelled lines in six languages (whole-labels.json,
// 'whole' and 'fragment'). No word list decides it. A lone word is never a fragment here (it may
// answer what ΠAN asked); scraps of noise are for the noise, echo and hub-silent checks
// (voice-id.js shortNoise, own-echo.js, routes/api.js). A line that cannot be read in time is whole,
// which is how it was before.
//
// Only lines of up to WHOLE_MAX_WORDS words are read: a cost limit (one embedding, shared with the
// other checks on the line by meaning-gate.js lineVector), not a decision.
//
// Held-out bench (evals/whole/whole_bench.mjs, the hub's embedder qwen3-embedding 0.6b, K=5, Dec 7):
// 12 made-up whole lines in six languages at 0.002 or less (fragment minus whole), 12 made-up
// openings at 0.013 to 0.204, 11 of 12 at 0.034 or more. The bar sits at 0.03: no whole line held,
// one opening missed (a Spanish one, 0.013), answered as before. More lines in the smaller
// languages move it.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const LABELS = join(HERE, 'whole-labels.json');

export const FRAGMENT_BAR = 0.03;
export const WHOLE_K = 5;
export const WHOLE_WAIT_MS = 600;
export const WHOLE_MAX_WORDS = 6;

// The embedder side is loaded on first use (routes/api.js imports this file only for a turn that
// needs it), so the rules below load with no database or model behind them, for the tests.
let _m = null;
function meaning() {
  if (!_m) _m = Promise.all([import('./meaning-gate.js'), import('./project-focus.js'), import('./memory/embeddings.js')])
    .then(([g, f, e]) => ({ lineVector: g.lineVector, classScores: f.classScores, cos: e.cosineSimilarity,
      set: g.labelSet('whole-label', [LABELS], { whole: 'whole', fragment: 'fragment' }) }));
  return _m;
}
export const prepareWhole = () => meaning().then((m) => m.set.prepare()).catch(() => false);

/** Pure: a fragment when it leads whole by the bar. */
export function fragmentFromScores(classes, bar = FRAGMENT_BAR) {
  const frag = classes?.find((x) => x.cls === 'fragment')?.s;
  const whole = classes?.find((x) => x.cls === 'whole')?.s;
  if (frag == null || whole == null) return false;
  return frag - whole >= bar;
}

/**
 * Pure: whether the line is read at all (more than one word, at most WHOLE_MAX_WORDS, not named, and
 * not heard as a question). A line the hub's ear wrote with a question mark ended on a question's
 * rise: it is asked, not begun. Both lines this held on the hub were questions, "So how much is that
 * total?" at 0.030 (Dec 10: nothing answered, he asked again 15 s later, "Did you hear me?").
 */
export function readsWhole({ words = 0, named = false, addressedNow = false, text = '' } = {}) {
  if (/\?["')\]]*\s*$/.test(String(text))) return false;
  return !named && !addressedNow && words >= 2 && words <= WHOLE_MAX_WORDS;
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

/** fragment minus whole for the line, or null when it cannot be read in time. Never throws. */
export async function fragmentMargin(text, { waitMs = WHOLE_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t) return null;
    const t0 = Date.now();
    const m = await meaning();
    const vp = m.lineVector(t, 1500);
    let refs = m.set.refs();
    if (!refs) { await within(m.set.prepare(), waitMs); refs = m.set.refs(); }
    if (!refs) return null;
    const v = await within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return null;
    const classes = m.classScores(v, refs, { cos: m.cos, k: WHOLE_K });
    const frag = classes.find((x) => x.cls === 'fragment')?.s;
    const whole = classes.find((x) => x.cls === 'whole')?.s;
    if (frag == null || whole == null) return null;
    return frag - whole;
  } catch { return null; }
}

/** True when the line is the opening of a thought, by meaning. Never throws. */
export async function fragmentByMeaning(text, opts = {}) {
  const m = await fragmentMargin(text, opts);
  return m != null && m >= FRAGMENT_BAR;
}

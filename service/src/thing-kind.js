// Is a thing in his memory a name, or an ordinary word a note writer took for one? (Dec 8 2026)
//
// The shelf (intuition/shelf.js) puts a thing's record in front of the model when his line names it,
// and a world question that names one of his things is not searched on the web (router.js). The note
// writer had made things of ordinary words: "What's" (also "what's going on"), "Θέλω" (want), "Πού"
// (also "Where"), "Dec" (also "December"), months and weekdays. So "what's the weather", "where is"
// and "this early in December" counted as questions about his own things, and got no lookup. By
// meaning, never a word list: the thing's name, its other names and what its note says it is, against
// thing-labels.json on the hub's embedder. Bench on his hub's 408 things (Dec 8): at WORD_BAR 0.12 the
// months, weekdays, What's, Θέλω, Πού, Nil and New Year's are words; people and projects are not
// (the nearest, a person, scored 0.112).
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const KINDS = labelSet('thing-label', [join(HERE, 'thing-labels.json')], { name: 'name', word: 'word' });
export const THING_K = 3;
export const WORD_BAR = 0.12;

/** Pure: the text a thing is judged by. */
export function thingText(name, aliases = [], what = '') {
  const also = (aliases || []).filter(Boolean).slice(0, 3);
  return `${name}${also.length ? ` (also ${also.join(', ')})` : ''}: ${String(what || '').slice(0, 120)}`;
}

/** Pure: an ordinary word when "word" leads "name" by the bar. */
export function wordFromScores(classes, bar = WORD_BAR) {
  const s = Object.fromEntries((classes || []).map((c) => [c.cls, c.s]));
  return Number.isFinite(s.word) && Number.isFinite(s.name) && s.word - s.name >= bar;
}

/** true: an ordinary word; false: a name; null: could not tell (kept as a name). Never throws. */
export async function isOrdinaryWord(text) {
  try {
    if (!KINDS.refs()) await KINDS.prepare();
    const refs = KINDS.refs();
    if (!refs) return null;
    const v = await lineVector(String(text || '').slice(0, 300), 4000);
    if (!v) return null;
    return wordFromScores(classScores(v, refs, { cos: cosineSimilarity, k: THING_K }));
  } catch { return null; }
}

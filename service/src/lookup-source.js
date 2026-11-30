// "Did you look it up?" answered from what PAN really did, by code (task 1166).
// Nov 30: asked why it looked up one question and not the other, the voice model made up a reason
// ("a bit too far afield"). It had looked up the second (DuckDuckGo, 4 lines, all page titles) and
// answered the first from what it knew. A model asked about its own steps guesses; this keeps the
// steps per device and says them.
// router.js calls noteLookup() when a world turn's lookup comes back, and lookupAnswer() before any
// model runs. A line of his with no record was answered without a lookup.
import { ENGINES } from './web-lookup.js';

const KEEP = 12;                 // turns per device
const FRESH_MS = 30 * 60_000;    // older lookups are not this talk any more
const byDevice = new Map();      // device -> [{ line, key, engine, lines, titles, tried, at }]

const keyOf = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// A results line with no whole sentence in it is a page title or a cut-off snippet ("7 things you
// should know about yawning - Health News", "... what is happening inside your brain ...").
const SENTENCE = /[\p{L}\p{N})%][.!](?:\s|$)/u;
// A page's blurb says what the page is about, not the answer: "Learn why yawning spreads so easily,
// and what your yawns can tell you" (made-up; the hub got lines like it on Nov 30, after the
// search fix; the model still said "I don't know the specific reasons"). Any date in front is dropped.
const BLURB = /^(?:[A-Z][a-z]{2} \d{1,2}, \d{4}\s*[-·–]?\s*)?(?:learn|find out|discover|read|see|explore|check out|get|here'?s|here is|click|watch|everything you need|all you need|what you need|this article|in this article)\b/i;
const ASKS_ONLY = /\?\s*$/;
const DATE_FRONT = /^[A-Z][a-z]{2} \d{1,2}, \d{4}\s*[-·–]?\s*/;
/** A line that only points at a page: a blurb ("Learn why ..."), a question, or one of each. */
const teaser = (s) => s.replace(DATE_FRONT, '').split(/(?<=[.!?])\s+/).filter(Boolean).every((x) => BLURB.test(x) || ASKS_ONLY.test(x));
const TITLE = { test: (s) => !SENTENCE.test(s) || teaser(s) };
/** True when no note holds a whole sentence of its own: page titles, cut-off bits and blurbs only. */
export function titlesOnly(notes) {
  return Array.isArray(notes) && notes.length > 0 && notes.every((n) => TITLE.test(String(n).trim()));
}
/**
 * True when every note only points at a page (blurbs and questions, no headline that could hold
 * the answer). The hub model said "I'm not sure" 6 times in 6 with such notes and answered plainly
 * 4 in 4 with none (Nov 30), so router.js asks without them.
 */
export function teasersOnly(notes) {
  return Array.isArray(notes) && notes.length > 0 && notes.every((n) => teaser(String(n).trim()));
}

/**
 * Remember what one turn looked up. found: lookupNotes()'s result ({ engine, notes }) or a Wikipedia
 * result; null when the lookup ran and brought nothing back.
 */
export function noteLookup(device, line, found, { from = '' } = {}) {
  const d = String(device || 'default');
  const list = byDevice.get(d) || [];
  const notes = found && Array.isArray(found.notes) ? found.notes : [];
  const engine = from === 'wikipedia' ? 'wikipedia' : String(found?.engine || '');
  list.push({ line: String(line || ''), key: keyOf(line), engine, lines: notes.length, titles: titlesOnly(notes), tried: true, at: Date.now() });
  while (list.length > KEEP) list.shift();
  byDevice.set(d, list);
}

/** The records for a device that are still this talk. */
export function lookupsFor(device, now = Date.now()) {
  return (byDevice.get(String(device || 'default')) || []).filter((r) => now - r.at < FRESH_MS);
}

// Past tense only: "can you look it up" and "why don't you look it up" ask for a lookup now.
const ASKS = /\b(?:did|didn'?t|did not|have|haven'?t|had|how come|why'?d|why not)\b[^.?!]{0,40}?\b(?:look(?:ed)?\s+(?:\w+\s+){0,2}up|search(?:ed)?|googl(?:e|ed)|(?:check|us)e?d?\s+(?:the\s+)?(?:web|internet|online))\b/i;
const NOT_PAST = /\b(?:can|could|will|would|should|please|go ahead and|don'?t you|do not you)\b[^.?!]{0,20}\b(?:look|search|google)/i;

/** True when his line asks whether PAN looked something up. */
export function asksAboutLookup(text) {
  const t = String(text || '');
  return ASKS.test(t) && !NOT_PAST.test(t);
}

const engineName = (e) => (e === 'wikipedia' ? 'Wikipedia on this computer' : ENGINES[e]?.name || (e ? e : 'the web'));
const LEAD = /^(?:(?:hey|hi|ok(?:ay)?)\s+)?(?:(?:pan|πan|παν)\b[,.!]?\s*)?(?:(?:and|so|ok(?:ay)?|well|but|oh|then|now|also)[,.!]?\s+)*(?:(?:and\s+)?(?:what|how) about\s+)?/i;
const short = (line) => {
  const words = String(line || '').replace(LEAD, '').replace(/[?.!]+$/, '').trim().split(/\s+/);
  return words.length > 8 ? words.slice(0, 8).join(' ') + '...' : words.join(' ');
};
const QUESTION = /\?\s*$|^(?:(?:and|so|well|but|ok(?:ay)?|oh)[,.]?\s+)*(?:(?:what|how) about\s+)?(?:why|how|what|who|whom|whose|where|when|which|is|are|was|were|do|does|did|can|could|will|would|should|has|have)\b/i;

/** What PAN did for one of his lines, in a sentence. */
function said(rec, line) {
  const q = `"${short(line)}"`;
  if (!rec) return `${q}: I didn't look that up. I answered from what I know.`;
  if (!rec.lines) return `${q}: I tried to look it up, but nothing came back, so I answered from what I know.`;
  const n = `${rec.lines} ${rec.lines === 1 ? 'line' : 'lines'}`;
  if (rec.titles) return `${q}: I looked it up on ${engineName(rec.engine)} and got ${n}, but only page titles and blurbs, so the answer was from what I know.`;
  return `${q}: I looked it up on ${engineName(rec.engine)} and answered from the ${n} I got.`;
}

/**
 * The spoken answer to "did you look it up" / "why didn't you look that up", or '' when the line
 * is not that. history: the talk before this line ("User: ..." / "PAN: ..."), oldest first.
 */
export function lookupAnswer(text, { device = '', history = '', now = Date.now() } = {}) {
  if (!asksAboutLookup(text)) return '';
  const recs = lookupsFor(device, now);
  const his = String(history || '').split('\n').map((l) => l.trim()).filter((l) => /^User\s*:/i.test(l))
    .map((l) => l.replace(/^User\s*:\s*/i, '').trim()).filter((l) => l && QUESTION.test(l.replace(LEAD, '')) && !asksAboutLookup(l));
  // His last two questions, newest last, so the answer runs in the order he asked them.
  let asked = his.slice(-2);
  if (!asked.length) asked = recs.slice(-2).map((r) => r.line);
  if (!asked.length) return "I haven't looked anything up in this talk.";
  // The talk holds the phone's words, the record the hub's own hearing: they can differ by a word.
  const close = (a, b) => {
    if (a === b) return true;
    const x = new Set(a.split(' ')), y = new Set(b.split(' '));
    let both = 0; for (const w of x) if (y.has(w)) both++;
    return both / Math.max(x.size, y.size) >= 0.75;
  };
  const find = (line) => { const k = keyOf(line); for (let i = recs.length - 1; i >= 0; i--) if (close(recs[i].key, k)) return recs[i]; return null; };
  return asked.map((line) => said(find(line), line)).join(' ');
}

/** Tests only. */
export function _reset() { byDevice.clear(); }

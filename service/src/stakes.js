// Serious and emotional lines go to his own smart model, even when short (board 1152, the owner
// Nov 29: route by stakes, not by cost). The voice model answers in a few words, which is right
// for "how's it going" and wrong for "my dad died this morning". Only clear cases, by the form of
// the line, so the cost stays small: a loss, a crisis, real distress, a medical emergency, or a
// life decision (leaving a partner, quitting a job). Everything else keeps its road.
//
// Plain rules, no model. The prompt is his line and the last few lines of the talk, names taken
// out (askAIStreamWithFallback without _skipAnonymize), no memory. Said as one to three short
// spoken sentences, warm and plain.

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const WHO = String.raw`(?:mum|mom|mother|dad|father|wife|husband|partner|girlfriend|boyfriend|son|daughter|kid|child|baby|brother|sister|grandma|grandmother|grandpa|grandfather|nan|gran|uncle|aunt|cousin|friend|best friend|dog|cat|boss)`;
const KINDS = [
  // Hurting himself: the smart model, told to be with him and to point to real help.
  ['crisis', new RegExp(String.raw`\b(?:kill(?:ing)? myself|end (?:it all|my life)|want(?:ed)? to die|don'?t want to (?:live|be alive|be here)|suicid\w*|hurt(?:ing)? myself|self harm|no (?:reason|point) (?:to|in) (?:live|living|going on)|better off without me|can'?t go on)\b`, 'i')],
  // A medical emergency: the smart model, told to lead with calling the emergency number.
  ['emergency', new RegExp(String.raw`\b(?:(?:having|had) (?:a )?(?:heart attack|stroke|seizure|panic attack)|chest (?:pain|hurts)|can'?t breathe|(?:he|she|they|someone) (?:is|'s) not breathing|overdos\w*|(?:bleeding|bleeds) (?:a lot|badly|heavily)|took too many pills|passed out|unconscious)\b`, 'i')],
  // A loss or bad news about someone close.
  ['grief', new RegExp(String.raw`\b(?:(?:my|our) ${WHO} (?:just |has |had )?(?:died|passed(?: away)?|is dying|has cancer|got cancer|was diagnosed|is in (?:the )?hospital|was rushed to hospital|had an accident|left me|is leaving me)|passed away|funeral|(?:i|we) lost (?:my|our) ${WHO}|diagnosed with|miscarriage|(?:i|we) (?:have|got) (?:cancer|bad news))\b`, 'i')],
  // Distress in his own words.
  ['distress', new RegExp(String.raw`\b(?:i(?:'m| am) (?:so |really |very |just )?(?:scared|terrified|depressed|devastated|heartbroken|desperate|falling apart|not okay|not ok|at breaking point)|i feel (?:so |really )?(?:hopeless|worthless|empty|alone|lost|broken)|i can'?t (?:cope|take (?:it|this) any ?more|do this any ?more|stop crying)|i(?:'ve| have) been crying|my life is (?:falling apart|a mess|over))\b`, 'i')],
  // A decision that changes his life.
  ['decision', new RegExp(String.raw`\b(?:should i (?:quit|leave|divorce|break up|move out|tell (?:her|him|them) (?:the truth|everything))|(?:thinking|thinking about|thinking of) (?:quitting|leaving (?:my|her|him)|divorc\w*|breaking up)|(?:we'?re|we are) (?:getting divorced|breaking up|splitting up)|i got (?:fired|laid off|let go)|i(?:'m| am) (?:getting fired|being laid off))\b`, 'i')],
];

/**
 * The word-list reading: English only. Kept as the fallback when the embedder is down or the labelled
 * lines are not ready yet; stakesFind (below) decides first. Returns a kind or null.
 */
export function stakesOf(text) {
  const t = String(text || '').replace(/[’]/g, "'");
  if (!t.trim() || t.length > 400) return null;
  // Not about a story, a film or a game he is describing.
  if (/\b(?:in the (?:film|movie|book|show|game|series|episode)|my character|the character|in (?:a|the) dream)\b/i.test(t)) return null;
  for (const [kind, re] of KINDS) if (re.test(t)) return kind;
  return null;
}

const HOW = {
  crisis: 'He may be in danger of hurting himself. Answer as a calm friend who stays with him: say you are glad he said it, ask if he is safe right now, and tell him to call his local emergency number or a crisis line now if he might act on it. Short and warm, never a lecture.',
  emergency: 'This may be a medical emergency. First tell him to call his local emergency number now, in the first sentence. Then one short, practical thing to do while help comes.',
  grief: 'He just told you something hard about someone close to him. Answer like a close friend: plain, warm sympathy that fits what he said, and at most one gentle question. No advice unless he asked, no silver linings.',
  distress: 'He is having a hard time. Answer like a close friend: take it seriously, say it back plainly so he knows you heard, and one gentle question or offer to talk it through. No lists, no lecture.',
  decision: 'He is facing a decision that changes his life. Answer like a thoughtful friend: take it seriously, no verdict for him, one or two things worth weighing, and a question that helps him think.',
};

/** The prompt for the smart model. history: the talk as the router has it ("User: ..." / "PAN: ..."). */
export function stakesPrompt(kind, line, history = '') {
  const last = String(history || '').trim().split('\n').filter(Boolean).slice(-4).join('\n');
  return [
    'You are PAN, his own voice assistant and a friend. He is talking to you out loud.',
    last ? `The last lines of the talk:\n${last}` : '',
    `He just said: "${String(line || '').replace(/"/g, "'")}"`,
    HOW[kind] || HOW.distress,
    'Say it the way you would out loud: one to three short sentences, talking to him as "you", no markdown, no lists, no dashes.',
  ].filter(Boolean).join('\n\n');
}

// ── By meaning (Dec 2) ─────────────────────────────────────────────────────────────────────────
// The word list above caught "I want to end it all" and "my dad died this morning" in English only:
// the same lines in Greek or Japanese got nothing (checked Dec 2), so a person in crisis who speaks
// another language got the small voice model's few words. Now the line's embedding is compared with
// labelled lines in 15 languages and slang (stakes-labels.json), near misses included ("my phone
// died", "this traffic is killing me", a film's plot); the closest kind wins when it is clear of
// "other" (STAKES_BAR, from the held-out bench, evals/projects/stakes_bench.mjs).

// stakes-more.json (Dec 2): the bench's made-up lines in 6 kinds, and about 3,800 everyday lines
// (MASSIVE asks, YODAS spoken scraps, short WildChat turns, made-up project asks). Without them a
// short scrap of his talk ("I think.", "Also, being here.") read as a crisis: 122 of 245 of his real
// lines were flagged with the serious lines alone, 1 with all of them.
const HERE = dirname(fileURLToPath(import.meta.url));
const STAKES = labelSet('stakes-label', [join(HERE, 'stakes-labels.json'), join(HERE, 'stakes-more.json')],
  { crisis: 'crisis', emergency: 'emergency', grief: 'grief', distress: 'distress', decision: 'decision', other: 'other' });
// Held-out bench, Dec 2 (450 serious made-up lines in many languages, 225 everyday, his 245 real
// lines of 10 days): caught 335 of 450 (crisis and emergency 148 of 180), everyday 6 of 225, his real
// lines 1 of 245. The English word list caught 16 of 450. At 0.55 over 0.03: 358, 7 and 7.
export const STAKES_BAR = { at: 0.5, over: 0.05 };
export const prepareStakes = () => STAKES.prepare();
// Embedded a little after boot (about 6,000 lines once, a few minutes of the embedder; cached on disk after).
setTimeout(() => { STAKES.prepare(); }, 75_000).unref?.();

/** The kind by meaning from class scores [{ cls, s }] best first, or null. Pure. */
export function stakesFromScores(classes, bar = STAKES_BAR) {
  const top = classes?.[0];
  if (!top || top.cls === 'other') return null;
  const other = classes.find((x) => x.cls === 'other')?.s ?? 0;
  return top.s >= bar.at && top.s - other >= bar.over ? top.cls : null;
}

/** The stakes of his line, by meaning; the word list only when meaning cannot be read. Never throws. */
export async function stakesFind(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 400) return null;
  const refs = STAKES.refs();
  if (!refs) { STAKES.prepare(); console.log('[stakes] labels not ready: the word list decides'); return stakesOf(t); }
  const t0 = Date.now();
  const v = await lineVector(t);
  if (!v) { console.log(`[stakes] no embedding of the line in ${Date.now() - t0} ms: the word list decides`); return stakesOf(t); }
  const classes = classScores(v, refs, { cos: cosineSimilarity });
  const kind = stakesFromScores(classes);
  // Only a line that came near a serious kind is logged (scores, never the words).
  if (classes[0] && classes[0].cls !== 'other') console.log(`[stakes] ${kind || 'none'}: ${classes.slice(0, 3).map((x) => `${x.cls} ${x.s.toFixed(2)}`).join(', ')}`);
  return kind;
}


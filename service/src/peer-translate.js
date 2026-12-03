// A line for a talk between two people's own ΠAN phones (board 1202) that neither phone can
// translate itself: the hub's own translator first (translate-local.js, MADLAD), and the smart model
// only when that has nothing, as the last resort (the owner, Dec 2: small model first, the big model
// is the last resort and the correct answer). Never the voice model: it garbled Greek.
//
// translateForPeer is pure apart from what it is handed (tested in __tests__/peer-translate.test.js).

import { translateLocal } from './translate-local.js';

const MAX_CHARS = 600;

/** A language's English name ("el" -> "Greek"), or the code. */
export function languageName(code) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch { return code; }
}

/** The prompt for the smart model: the line and the two languages, nothing else of his. */
export function bigPrompt(text, src, tgt) {
  return [
    `Translate this line, said out loud in a conversation, from ${languageName(src)} into ${languageName(tgt)}.`,
    'Reply with the translation only: no quotes, no notes, no other words.',
    String(text),
  ].join('\n\n');
}

async function bigTranslate(text, src, tgt) {
  const { smartModel, smartModelMissing } = await import('./smart-model-pick.js');
  if (smartModelMissing()) return null;
  const { askAI } = await import('./llm.js');
  const out = await askAI(bigPrompt(text, src, tgt), { model: smartModel(), caller: 'peer-translate', maxTokens: 300, timeout: 20_000 });
  return typeof out === 'string' ? out.trim() : null;
}

/**
 * { text, by: 'same' | 'local' | 'smart' }, or null when nobody could. local and big are handed in
 * by tests; they default to the hub's translator and the person's smart model.
 */
export async function translateForPeer(text, src, tgt, { local = translateLocal, big = bigTranslate } = {}) {
  const t = String(text || '').trim().slice(0, MAX_CHARS);
  const s = String(src || '').toLowerCase().slice(0, 5);
  const g = String(tgt || '').toLowerCase().slice(0, 5);
  if (!t || !s || !g) return null;
  if (s === g) return { text: t, by: 'same' };
  const l = await Promise.resolve(local(t, s, g)).catch(() => null);
  if (l && String(l).trim()) return { text: String(l).trim(), by: 'local' };
  const b = await Promise.resolve(big(t, s, g)).catch(() => null);
  return b && String(b).trim() ? { text: String(b).trim(), by: 'smart' } : null;
}

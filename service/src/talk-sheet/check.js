// The check after a reply is written (board 1206): does it go against something he told ΠAN? The
// case: he says something about his own situation, and the next reply assumes the opposite (a car
// talk on Dec 3 did that twice). A tiny model reads the numbered facts and the reply and
// answers YES <number> or NO; one redo, then the reply stands (GAVA: what he says about his own life
// is accepted at once).

/** The check's prompt. facts: [{ text }]. */
export function checkPrompt(facts, reply) {
  return [
    'Facts the person told you about his own life or situation (they are true):',
    facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n'),
    `A reply that was written to him: "${String(reply || '').replace(/"/g, "'")}"`,
    'Does the reply say or assume something that goes against one of the facts? Answer with exactly YES and the fact\'s number, or NO.',
  ].join('\n\n');
}

/** Pure: the check model's answer. { bad, fact } where fact is the 1-based number or 0. */
export function parseCheck(out, nFacts = 0) {
  const t = String(out || '').trim();
  const m = t.match(/^\W*(YES|NO)\b\D*(\d+)?/i);
  if (!m || m[1].toUpperCase() === 'NO') return { bad: false, fact: 0 };
  const n = Number(m[2] || 0);
  return { bad: true, fact: n >= 1 && n <= nFacts ? n : 0 };
}

/**
 * Ask the check model. ask(prompt) gives the model's text or throws. No facts, no reply, a slow or
 * broken model: { bad: false } (the reply stands).
 */
export async function contradicts({ facts, reply, ask, timeoutMs = 2500 }) {
  if (!facts?.length || !String(reply || '').trim() || !ask) return { bad: false, fact: 0, ms: 0 };
  const t0 = Date.now();
  try {
    const out = await Promise.race([ask(checkPrompt(facts, reply)), new Promise((r) => setTimeout(() => r(null), timeoutMs))]);
    if (out == null) return { bad: false, fact: 0, ms: Date.now() - t0, timedOut: true };
    return { ...parseCheck(out, facts.length), ms: Date.now() - t0 };
  } catch { return { bad: false, fact: 0, ms: Date.now() - t0 }; }
}

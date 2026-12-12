// Which held acts are risky (board 1339, the owner Dec 9 2026). A risky act (money, buying, deleting,
// posting in public, sharing his data, changing something on a computer) is not done on a spoken yes:
// it needs the Allow tap plus his fingerprint, proven by his phone's signing key (acts-approve.js). A
// message to someone he knows stays a voice yes. By meaning, on the read-back question ΠAN asks (built
// by code from the act itself), against risk-labels.json on the hub's embedder; when it cannot tell,
// risky. A command that changes a computer is risky whatever its words (the model's own changes flag).
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';
import { cosineSimilarity } from './memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RISK = labelSet('risk-label', [join(HERE, 'risk-labels.json')], { risky: 'risky', plain: 'plain' });
export const RISK_K = 3;
export const PLAIN_LEAD = 0.05;   // plain only when it clearly leads; a close call is risky
// A command the model calls a read runs with no yes, so it must be clearly a read (bench Dec 9: an
// install scored 0.046 toward plain; reads like free -m 0.16, Get-PSDrive 0.11, uptime 0.10).
export const COMMAND_PLAIN_LEAD = 0.08;
setTimeout(() => { RISK.prepare(); }, 18_000).unref?.();

/** Pure: plain only when "plain" leads "risky" by the lead. */
export function plainFromScores(classes, lead = PLAIN_LEAD) {
  const s = Object.fromEntries((classes || []).map((c) => [c.cls, c.s]));
  return Number.isFinite(s.plain) && Number.isFinite(s.risky) && s.plain - s.risky >= lead;
}

/** A read-back question read by meaning: true risky, false plain; true when it cannot tell. Never throws. */
export async function riskyByMeaning(q, lead = PLAIN_LEAD) {
  try {
    const t = String(q || '').slice(0, 300);
    if (!t) return true;
    if (!RISK.refs()) await RISK.prepare();
    const refs = RISK.refs();
    if (!refs) return true;
    const v = await lineVector(t, 3000);
    if (!v) return true;
    return !plainFromScores(classScores(v, refs, { cos: cosineSimilarity, k: RISK_K }), lead);
  } catch { return true; }
}

/** Is this held act risky? h: { name, args, q }. true when it cannot tell. Never throws. */
export async function riskyAct(h) {
  if (!h) return true;
  // A command the model says changes something is risky whatever its words; one it calls a read is
  // still read by meaning (a page in front of the model could make it call a delete a read).
  if (h.name === 'computer_run' && String(h.args?.changes || '').trim().toLowerCase() !== 'no') return true;
  return riskyByMeaning(h.q, h.name === 'computer_run' ? COMMAND_PLAIN_LEAD : PLAIN_LEAD);
}

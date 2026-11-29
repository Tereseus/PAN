// Told rules (board 1137, the owner Nov 28): an instruction for later, "if I ever say X, you have to
// say Y" / "whenever someone asks X, tell them Y". He set one up and the next line, which asked X,
// got "I don't know" from both hub models: nothing kept it. A standing instruction needed "from now
// on" and lasted two hours.
//
// Read by FORM, never by subject: a line with a condition on what he (or anyone) says or asks AND an
// instruction for what ΠAN says then. The rule is kept on the hub (setting `told_rules`), the owner's
// only, until he drops it. A later line that asks the same thing (every content word of the trigger
// in it) is answered by the bigger model with the rule in front of it (router.js, kind TOLD_RULE).

import { get, run } from './db.js';

const CONDITION = /\b(?:if|when|whenever|every ?time|next time|any ?time)\s+(?:i|anyone|anybody|someone|somebody|people|they|he|she|my \w+)\s+(?:ever\s+|again\s+)?(?:say|says|said|ask|asks|asked|tell|tells|mention|mentions|bring(?:s)? up)\b/i;
const INSTRUCTION = /\b(?:you|u|pan)\s+(?:(?:have|need|got|ought)\s+to|gotta|should|must|will|'ll|can|are going to|are gonna)\s+(?:just\s+|always\s+)?(?:say|tell|answer|respond|reply|explain|give|go with)\b|(?:^|[,.;]\s*)(?:then\s+|just\s+)?(?:say|tell (?:them|him|her|me|people)|answer|reply)\b/i;
const CLEAR = /\b(?:forget|drop|delete|cancel|stop using)\s+(?:that|the|this|my|all (?:the|my)?)\s*(?:told )?(?:rules?|jokes?|instructions?|answers?)\b/i;
const STOP = new Set(['the', 'and', 'but', 'for', 'you', 'your', 'are', 'was', 'were', 'has', 'have', 'had', 'what', 'how', 'who', 'why', 'when', 'where', 'which', 'that', 'this', 'there', 'then', 'than', 'they', 'them', 'with', 'from', 'about', 'just', 'like', 'alright', 'all', 'right', 'okay', 'yeah', 'well', 'pan', 'pam', 'does', 'did', 'can', 'could', 'would', 'should', 'will', 'its', "it's", 'is', 'are', 'my', 'me', 'mine', 'our', 'ever', 'again', 'really', 'actually', 'tell', 'say', 'ask']);
const MAX_RULES = 50;

/** The words of a line that name its subject (3+ letters, not grammar or filler). */
export function contentWords(s) {
  return [...new Set((String(s || '').toLowerCase().replace(/[’']/g, "'").match(/[a-z][a-z']{2,}/g) || []).filter((w) => !STOP.has(w)))];
}

/** His lines in the talk the phone sent ("User: ..."), newest last. */
function hisLines(history) {
  return String(history || '').split('\n').filter((l) => /^User:\s/.test(l)).map((l) => l.replace(/^User:\s*/, '').trim()).filter(Boolean);
}

/**
 * The rule a line sets, or null. { trigger, text }: the trigger is what he said after "if I say";
 * "that" / "this" / "it" there means his line before this one.
 */
export function ruleFrom(text, history = '') {
  const t = String(text || '');
  const m = t.match(CONDITION);
  if (!m || !INSTRUCTION.test(t.slice(m.index + m[0].length))) return null;
  let trigger = t.slice(m.index + m[0].length).split(/[,.;!?]|\b(?:in front of|around|to my|then|you)\b/i)[0].trim();
  if (!contentWords(trigger).length || /^(?:that|this|it|so|the same)\b/i.test(trigger)) {
    const before = hisLines(history).filter((l) => l !== t.trim()).pop();
    if (!before) return null;
    trigger = before;
  }
  if (!contentWords(trigger).length) return null;
  return { trigger: trigger.slice(0, 200), text: t.trim().slice(0, 600) };
}

// Bench turns keep their rules here, never in his settings.
let benchRules = [];
export function loadRules(bench = false) {
  if (bench) return benchRules.slice();
  try {
    const row = get("SELECT value FROM settings WHERE key = 'told_rules'");
    const v = row ? JSON.parse(row.value) : [];
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function saveRules(rules, bench = false) {
  if (bench) { benchRules = rules.slice(-MAX_RULES); return; }
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('told_rules', :v, datetime('now','localtime'))", { ':v': JSON.stringify(rules.slice(-MAX_RULES)) });
}

/** Keeps a rule; a newer one for the same trigger replaces the old. */
export function keepRule(rule, bench = false) {
  const words = contentWords(rule.trigger).sort().join(' ');
  const rules = loadRules(bench).filter((r) => contentWords(r.trigger).sort().join(' ') !== words);
  rules.push({ ...rule, at: Date.now() });
  saveRules(rules, bench);
}

/** The rule his line asks for: every content word of a trigger is in the line. Newest first. */
export function ruleFor(text, rules = loadRules()) {
  const have = new Set(contentWords(text));
  for (let i = rules.length - 1; i >= 0; i--) {
    const need = contentWords(rules[i].trigger);
    if (need.length && need.every((w) => have.has(w))) return rules[i];
  }
  return null;
}

/** "Forget that rule": drops the newest rule (or all with "all"). Returns how many were dropped. */
export function clearRules(text, bench = false) {
  if (!CLEAR.test(String(text || ''))) return 0;
  const rules = loadRules(bench);
  if (!rules.length) return 0;
  if (/\ball\b/i.test(text)) { saveRules([], bench); return rules.length; }
  saveRules(rules.slice(0, -1), bench);
  return 1;
}

/**
 * The turn's told rule work, by code: { set } when this line sets one (said back plainly), { cleared }
 * when it drops one, { hit } when it asks a kept one, or null.
 */
export function toldRuleTurn(text, history = '', { bench = false } = {}) {
  const cleared = clearRules(text, bench);
  if (cleared) return { cleared, response: cleared > 1 ? `Okay, I've dropped all ${cleared} of them.` : "Okay, I've dropped that one." };
  const rule = ruleFrom(text, history);
  if (rule) {
    keepRule(rule, bench);
    return { set: rule, response: `Got it. When it comes up again, I'll answer the way you just told me.` };
  }
  const hit = ruleFor(text, loadRules(bench));
  return hit ? { hit } : null;
}

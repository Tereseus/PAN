// His smart model searches ΠAN's memory itself (board 1243, the owner Dec 5). Until now the smart model
// got fixed context only (his Claude memory notes, the project notes of a line read as a project
// question). Asked what his WOE Map Creation thread last fixed, the line was read as a thinking
// question, the thread's messages of that morning were never in the prompt, and it said it found
// nothing, though ΠAN had them. His decision: his own smart model may search everything; his memory
// is work he already did with Claude, and ordinary talk does not matter to him. What could cost money
// (account, card and ID numbers, passwords, keys and tokens) never goes out.
//
// One read-only tool, search_memory, on its own MCP endpoint (routes/mcp-pan.js /mcp/pan/smart).
// The kept Claude program (smart-ready.js) and the one-off Claude path (llm.js) are both pointed at
// it. Who may use it is decided per turn, here: a line on the owner's own turn at scrub level 'off'
// carries a short-lived key in its prompt (smart-context.js), and the tool answers only with a key
// that is live. A person's turn has no key, so the same program cannot search for them.
//
// Every result is scrubbed of money and secret formats before it leaves (scrubSecrets). Nothing here
// decides by words: the scrub matches number and key formats.

import { randomBytes } from 'crypto';
import { searchHit } from './mcp/pan-tools.js';
import { get } from './db.js';

export const MEMORY_TOOL = { name: 'search_memory', server: 'panmem', keyMs: 5 * 60_000, limit: 10, maxLimit: 20, hitChars: 700 };
/** The tool's name as Claude's allowed-tools list writes it. */
export const MEMORY_TOOL_ALLOWED = `mcp__${MEMORY_TOOL.server}__${MEMORY_TOOL.name}`;

/** This server's own address, for the tool's endpoint and its search: dev's port on the dev server. */
export function ownBase() {
  const port = process.env.PAN_DEV ? (process.env.PAN_PORT || 7781) : 7777;
  return `http://127.0.0.1:${port}`;
}
/**
 * Where the search reads: this server. On the dev server only, the setting dev_memory_from_prod 'on'
 * reads the live hub's memory instead (read only): dev's own copy is days old, so a test question
 * about this morning's work could not be found there.
 */
export function searchBase() {
  if (process.env.PAN_DEV) {
    try { if (String(get("SELECT value FROM settings WHERE key = 'dev_memory_from_prod'")?.value || '').replace(/^"|"$/g, '') === 'on') return 'http://127.0.0.1:7777'; } catch {}
  }
  return ownBase();
}
/** The MCP config the Claude program runs with: the one search endpoint and nothing else. */
export function memoryMcpConfig(base = ownBase()) {
  return { mcpServers: { [MEMORY_TOOL.server]: { type: 'http', url: `${base}/mcp/pan/smart` } } };
}

// ---- keys: which turns may search ----

const keys = new Map();   // key -> expires at
/** A key for one turn's prompt. */
export function grantSearch(now = Date.now(), ms = MEMORY_TOOL.keyMs) {
  for (const [k, t] of keys) if (t <= now) keys.delete(k);
  const k = randomBytes(9).toString('base64url');
  keys.set(k, now + ms);
  return k;
}
/** Whether a key is live. */
export function searchKeyLive(key, now = Date.now()) {
  const t = keys.get(String(key || ''));
  return !!t && t > now;
}
/** The line his smart model gets with the key (smart-context.js). */
export function searchLine(key) {
  return `You can search his ΠAN memory with the ${MEMORY_TOOL.name} tool, key ${key}: every Claude thread of his, what they did and reported, his voice talks and notes. Use it when the answer depends on his past work, his projects or his threads (for example what a thread last fixed or decided), and the notes above do not hold it. Results with every word of the search come first, newest first, so for what a thread or project did last, search its name alone; try other words once if nothing fits. Each result has its date: say how recent it is when that matters. Then answer in a sentence or two from what you found. Do not say you searched unless it matters.`;
}

// ---- the scrub: money and secret formats ----

// Each: a format, and what it becomes. Order matters: keys and long tokens before plain numbers.
const SECRET_FORMATS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[PRIVATE-KEY]'],
  [/\b(?:sk|pk|rk)-(?:ant-|or-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}/g, '[KEY]'],
  [/\b(?:ghp|gho|ghu|ghs|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g, '[KEY]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[KEY]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[KEY]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[TOKEN]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g, '$1 [TOKEN]'],
  // name=value and name: value for passwords, PINs, secrets, keys and tokens (an .env line, a config).
  [/\b((?:[A-Za-z0-9]+_)*(?:PASSWORD|PASSWD|PWD|PASS|PIN|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)(?:_[A-Za-z0-9]+)*)(\s*[:=]\s*)(["']?)[^\s"']{3,}\3/gi, '$1$2[SECRET]'],
  // IBAN: two letters, two digits, then 11 to 30 letters and digits, spaces allowed every four.
  [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, '[IBAN]'],
  // Card numbers: 13 to 19 digits, in groups of four or whole.
  [/\b(?:\d{4}[- ]){3}\d{1,7}\b/g, '[CARD]'],
  // US social security numbers, written with dashes.
  [/\b\d{3}-\d{2}-\d{4}\b/g, '[ID]'],
];
// Account, routing and ID numbers written as one run of 8 to 19 digits. A time stamp (10 or 13 digits
// starting 1 or 2: seconds or milliseconds since 1970) is kept: search results are full of them.
const LONG_NUMBER = /(?<![\w.:/-])\d{8,19}(?![\w.:/-])/g;
const isStamp = (d) => (d.length === 10 || d.length === 13) && /^1[6-9]|^2[0-1]/.test(d);

/** Pure: the text with every money and secret format replaced. */
export function scrubSecrets(text) {
  let t = String(text ?? '');
  for (const [re, to] of SECRET_FORMATS) t = t.replace(re, to);
  return t.replace(LONG_NUMBER, (d) => (isStamp(d) ? d : '[NUMBER]'));
}

/** Pure: one search answer, as the tool returns it, scrubbed. r: /dashboard/api/events' answer. */
export function toolResult(r, { hitChars = MEMORY_TOOL.hitChars } = {}) {
  const events = (r?.events || []).map(searchHit).map((h) => ({
    when: h.when, type: h.type, match: h.match,
    text: scrubSecrets(String(h.text || '').slice(0, hitChars + 40)),
  }));
  const notes = (r?.notes || []).map((n) => ({ name: scrubSecrets(n.name), record: scrubSecrets(String(n.record || '').slice(0, 1200)) }));
  const out = { notes, events };
  if (!events.length && !notes.length) out.hint = 'Nothing matched. Try fewer or other words once.';
  return out;
}

/** Runs one search through this server's own search, scrubbed. */
export async function searchMemory(q, limit = MEMORY_TOOL.limit, base = searchBase()) {
  const n = Math.max(1, Math.min(MEMORY_TOOL.maxLimit, Number(limit) || MEMORY_TOOL.limit));
  const res = await fetch(`${base}/dashboard/api/events?q=${encodeURIComponent(String(q || '').slice(0, 200))}&limit=${n}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`search ${res.status}`);
  return toolResult(await res.json());
}

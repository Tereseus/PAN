// His smart model searches ΠAN's memory itself (board 1243, the owner Dec 5). Until now the smart model
// got fixed context only (his Claude memory notes, the project notes of a line read as a project
// question). Asked what his WOE Map Creation thread last fixed, the line was read as a thinking
// question, the thread's messages of that morning were never in the prompt, and it said it found
// nothing, though ΠAN had them. His decision: his own smart model may search everything; his memory
// is work he already did with Claude, and ordinary talk does not matter to him. What could cost money
// (account, card and ID numbers, passwords, keys and tokens) never goes out.
//
// One read-only tool, search_memory, on its own MCP endpoint (routes/mcp-pan.js /mcp/pan/smart).
// Since board 1250 (Dec 5) the same endpoint and key also carry ΠAN's own acts and reads
// (smart-tools.js); the key now carries its turn, so every tool knows whose line it acts for.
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
import { benchContext, isBench } from './bench-context.js';
import { hasOutsideBesides } from './outside-text.js';

export const MEMORY_TOOL = { name: 'search_memory', server: 'panmem', keyMs: 5 * 60_000, limit: 10, maxLimit: 20, hitChars: 700 };
/** The tool's name as Claude's allowed-tools list writes it. */
export const MEMORY_TOOL_ALLOWED = `mcp__${MEMORY_TOOL.server}__${MEMORY_TOOL.name}`;
// ΠAN's own acts and reads on the same endpoint, same key (smart-tools.js, board 1250): what the hub
// already does from a voice line, so his smart model uses it instead of saying it can't.
export const SMART_TOOL_NAMES = ['about_pan', 'claude_messages', 'list_threads', 'thread_last_answer', 'send_to_thread', 'take_photo', 'last_photo',
  'set_timer', 'set_alarm', 'save_note', 'save_rule', 'list_rules', 'what_screens_show', 'home_list', 'home_switch',
  // His phone's apps (board 1326, phone-use.js): moves go ahead, phone_commit waits for his yes.
  'phone_read', 'phone_open', 'phone_tap', 'phone_type', 'phone_scroll', 'phone_back', 'phone_commit',
  // His computers through a shell (board 1333, computer-use.js): commands that change something wait for his yes.
  'computer_list', 'computer_run', 'computer_open', 'computer_show',
  // The phone's own acts with no shell (board 1332, app 0.5.133): open an app, the flashlight, a Settings page.
  'phone_app', 'phone_flashlight', 'phone_config_page'];
/** Every tool on the endpoint, as the allowed-tools list writes them. */
export const SMART_TOOLS_ALLOWED = [MEMORY_TOOL_ALLOWED, ...SMART_TOOL_NAMES.map((n) => `mcp__${MEMORY_TOOL.server}__${n}`)];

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
/** The MCP config the Claude program runs with: the one ΠAN endpoint and nothing else. */
export function memoryMcpConfig(base = ownBase()) {
  return { mcpServers: { [MEMORY_TOOL.server]: { type: 'http', url: `${base}/mcp/pan/smart` } } };
}

// ---- keys: which turns may search ----

const keys = new Map();    // key -> { until, turn }
const turns = new Map();   // turn id -> the turn's record (one per turn, however many keys it got)

/**
 * What the tools need to know of the turn a key was made for (smart-tools.js): who spoke, on which
 * device, his line and the talk before it (for the safety gate), whether it is a test or a Don't
 * remember turn, and whether outside text was read this turn. effects: what the turn's reply must
 * carry to the phone (router.js routeStream adds them to the done event).
 */
export function turnRecord(context = {}, line = '') {
  const device = String(context.device_id || '');
  const store = benchContext.getStore();
  return {
    turn_id: context.turn_id || null, device_id: device || null, source: String(context.source || ''),
    person: !!context.person, voice_his: context.voice_his, wearer: context.wearer,
    text: String(line || ''), history: String(context.conversation_history || ''),
    canCamera: !!context.canCamera,
    bench: isBench() || /-bench$/.test(device) || /benchmark|regression/.test(String(context.source || '')),
    // After his yes, a job that goes on with what a command printed: that text is outside text (router.js after_yes).
    forget: !!store?.forget, outside: !!context.after_yes?.outside, ...(context.after_yes?.outside ? { outsideFrom: [context.after_yes.outside] } : {}), closed: false,
    effects: { actions: [], camera: false, done: [] },
  };
}

/** A key for one turn's prompt. turn: its record (turnRecord); the same turn keeps one record. */
export function grantSearch(now = Date.now(), ms = MEMORY_TOOL.keyMs, turn = null) {
  for (const [k, v] of keys) if (v.until <= now) keys.delete(k);
  for (const [id, r] of turns) if (!r.until || r.until <= now) turns.delete(id);
  let rec = turn;
  if (rec?.turn_id) {
    const had = turns.get(rec.turn_id);
    if (had) { had.text = rec.text || had.text; rec = had; }
    else turns.set(rec.turn_id, rec);
  }
  if (rec) rec.until = Math.max(rec.until || 0, now + ms);
  const k = randomBytes(9).toString('base64url');
  keys.set(k, { until: now + ms, turn: rec });
  return k;
}
/** Whether a key is live. */
export function searchKeyLive(key, now = Date.now()) {
  const v = keys.get(String(key || ''));
  return !!v && v.until > now;
}
/** The turn record a live key was made for, or null. */
export function turnOfKey(key, now = Date.now()) {
  const v = keys.get(String(key || ''));
  return v && v.until > now ? v.turn || null : null;
}
/** Outside text was read this turn (a search result, a thread's answer, a photo's words). */
export function markOutside(key, { inTalk = false, from = [] } = {}) {
  const r = turnOfKey(key);
  if (r) {
    r.outside = true;
    if (inTalk) r.outsideInTalk = true;
    // Which kinds of outside text (the blocks' from="..."), so a refusal can say what is in the talk
    // in plain words, and the log shows what blocked (car drive Dec 7: he could not tell why).
    if (from.length) r.outsideFrom = [...new Set([...(r.outsideFrom || []), ...from])];
  }
}
/** Pure: the from="..." of each outside block in a prompt, window titles left out. */
export function outsideSources(prompt) {
  const out = new Set();
  for (const m of String(prompt || '').matchAll(/<outside id="[0-9a-z]+"(?: from="([^"]*)")?>/g)) {
    const f = (m[1] || '').trim();
    if (f !== 'window') out.add(f || 'unknown');
  }
  return [...out];
}
// The key as the prompt line writes it (searchLine).
const KEY_IN = new RegExp(`${MEMORY_TOOL.name} tool, key ([A-Za-z0-9_-]{8,})`);
/**
 * Called with the whole prompt as it goes to his Claude (llm.js): a prompt that holds outside text
 * (web notes, a photo's words, a thread's answer in the talk) marks its turn the way the router's
 * own action gate does (hasOutsideBesides: window titles do not count).
 */
export function noteToolPrompt(prompt) {
  const p = typeof prompt === 'string' ? prompt : JSON.stringify(prompt ?? '');
  const k = p.match(KEY_IN)?.[1];
  // In the prompt itself (the talk lines can hold a photo's words for many turns): asking again
  // next turn does not clear it (smart-tools.js gateFor, report 119).
  if (k && hasOutsideBesides(p)) markOutside(k, { inTalk: true, from: outsideSources(p) });
}
/** Pure: the done event with what this turn's tools asked of the phone, or as it was. */
export function withEffects(ev, rec) {
  const e = rec?.effects;
  if (!ev || ev.type !== 'done' || !e || (!e.actions.length && !e.camera && !e.done.length)) return ev;
  const result = { ...(ev.result || {}) };
  if (e.actions.length) result.actions = [...(Array.isArray(result.actions) ? result.actions : []), ...e.actions];
  if (e.camera) result.camera = true;
  result.tools_done = e.done.slice();
  return { ...ev, result };
}
/** The turn's done event with its tools' effects (router.js routeStream); the turn is then over. */
export function turnEffects(ev, turnId) {
  const rec = turnId ? turns.get(turnId) : null;
  if (!rec || rec.closed) return ev;
  // Said "still on it" and working on in the background: the line is not over until that answer comes
  // (report 221, 2026-12-12: typing into Discord was refused as "that line is over" and ΠAN said its
  // access had expired).
  if (!rec.later) rec.closed = true;
  return withEffects(ev, rec);
}
/** The turn goes on in the background after ΠAN said it is still on it (router.js answer-later). */
export function turnGoesOn(turnId, now = Date.now(), ms = MEMORY_TOOL.keyMs) {
  const rec = turnId ? turns.get(turnId) : null;
  if (rec && !rec.closed) { rec.later = true; rec.until = Math.max(rec.until || 0, now + ms); }
}
/** The background answer came: now the turn is over. */
export function turnOver(turnId) {
  const rec = turnId ? turns.get(turnId) : null;
  if (rec) { rec.later = false; rec.closed = true; }
}
/** Whether a tool did something on this turn (router.js: no "I didn't save that" over a real save). */
export function toolsDid(turnId) {
  const rec = turnId ? turns.get(turnId) : null;
  return !!rec?.effects.done.length;
}
/** The line his smart model gets with the key (smart-context.js). */
export function searchLine(key) {
  return `You can search his ΠAN memory with the ${MEMORY_TOOL.name} tool, key ${key}: every Claude thread of his, what they did and reported, his voice talks and notes. Use it when the answer depends on his past work, his projects or his threads (for example what a thread last fixed or decided), and the notes above do not hold it. Results with every word of the search come first, newest first, so for what a thread or project did last, search its name alone; try other words once if nothing fits. Each result has its date: say how recent it is when that matters. Then answer in a sentence or two from what you found. Do not say you searched unless it matters.`
    + ` The same key works ΠAN's own tools for him: his Claude threads (list them, read one's last answer, send one a message), his phone's camera (a new photo, the last one), timers and alarms on his phone, notes, rules he gives you, what his screens show, his home's lights and plugs, and his computers (run a command, open a program or page, show a file from one on his phone). When he asks for one of these, use the tool; never say you can't do what a tool here does.`
    // Speed (Dec 8, hub timing marks): a turn whose first act was a tool call was silent until the tool
    // came back, 2.3 to 4.9 s, against about 0.5 s for the first word with no tool. A few words first
    // are heard while the tool runs.
    + ` Before your first tool call, write a few spoken words first (what you are about to do, such as "Let me check." or "Opening Maps."), never that it is already done; then call the tool. After it, say only what is new: do not say again what you said before it.`
    // The owner, Dec 7: what ΠAN cannot see or does not know about his own things goes to his ΠAN
    // thread, which can look at the code, the hub and his computers (board 1318).
    + ` When you cannot see something or do not know the answer about his own things (his phone or computers, their settings, ΠAN itself, his projects) and the tools and notes here do not hold it, do not stop at "I can't see that" or "I don't know": send the question to his ΠAN thread with send_to_thread (thread "ΠΑΝ", its exact title), in his words plus what you could not find, and tell him in a few words that you are finding out. Its answer reaches him when it comes. Not for things the world knows: answer those or say plainly you are not sure.`;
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

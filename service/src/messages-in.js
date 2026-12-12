// messages-in.js — messages from his other apps, for Intuition and Memory (board 1367).
//
// The owner, Dec 10: every message from every messenger (Discord, Instagram, Facebook Messenger, Slack,
// email, texts, anything) should reach Intuition, so ΠAN knows who is writing, what about, and whether
// it matters to what he is doing today and this month. The phone app reads them off its notifications
// (android MessageListener, off until he turns on Settings > Privacy > Messages from your apps) and posts
// them to POST /api/v1/messages/in (routes/api.js). Owner's devices only.
//
// Each message is kept as a MessageIn row in the events table (so Memory and search find it) and in a
// short list here for Intuition (recentMessages). Nothing is answered or sent from here.
//
// Which ones matter (1367 step 2): each new chat's lines are put to the hub's OWN model (never a cloud
// one: these are his friends' words) with what he is working on, from the project notes (projects.js:
// each project's summary, who waits on him, who he waits on). It answers whether the message matters
// to him and why: work (which project), a friend, his life, or nothing (ads, codes, group noise). One
// that matters is a pick: written as a MessagePicked event and shown to Intuition (signals.messages).
// The judge waits while he talks, like the other background jobs.

import { scrubSecrets } from './memory-tool.js';

export const MESSAGES_IN = {
  maxBatch: 100,        // messages in one post
  maxText: 2000,        // characters of one message
  keep: 300,            // messages held for Intuition
  seen: 5000,           // keys remembered to drop a message sent twice
};

const _recent = [];         // newest last: { app, app_name, conversation, sender, text, at, group, device }
const _seen = new Map();    // key -> true, oldest first

// A one-time code in a message ("Your code is 482913") is masked before it is kept: it is a key, not
// something to remember. Card, account and key formats are masked by scrubSecrets.
const CODE = /\b(code|otp|pin|passcode|password|verification|verify|security|login|sign[- ]?in)\b([^.\n]{0,40}?)\b(\d[\d -]{2,8}\d)\b/gi;
export function maskCodes(text) {
  return scrubSecrets(String(text ?? '')).replace(CODE, (_, word, mid) => `${word}${mid}[CODE]`);
}

const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Pure: one message as posted, checked and trimmed; null when it is not one. */
export function cleanMessage(m, now = Date.now()) {
  if (!m || typeof m !== 'object') return null;
  const text = maskCodes(str(m.text, MESSAGES_IN.maxText));
  const app = str(m.app, 120);
  if (!text || !app) return null;
  const at = Number(m.at);
  return {
    app,
    app_name: str(m.app_name, 60) || app,
    conversation: str(m.conversation, 200),
    sender: str(m.sender, 120),
    text,
    at: Number.isFinite(at) && at > 0 && at <= now + 60_000 ? at : now,
    group: m.group === true,
  };
}

/** Pure: the key that tells a message sent twice (the phone retries after a dropped link). */
export const messageKey = (m) => [m.app, m.conversation, m.sender, Math.floor(m.at / 1000), m.text].join('|');

/** Pure: the line kept in Memory and shown in search: "Alex on Discord, in general: what does the hub cost?" */
export function messageLine(m) {
  const who = m.sender || 'Someone';
  const where = m.conversation && m.conversation !== m.sender ? `, in ${m.conversation}` : '';
  return `${who} on ${m.app_name}${where}: ${m.text}`;
}

/**
 * Takes a batch: drops what is not a message and what was taken already, keeps the rest for Intuition.
 * Returns the new ones (the route writes each to the events table).
 */
export function takeMessages(list, device = null, now = Date.now()) {
  const out = [];
  for (const raw of (Array.isArray(list) ? list : []).slice(0, MESSAGES_IN.maxBatch)) {
    const m = cleanMessage(raw, now);
    if (!m) continue;
    const k = messageKey(m);
    if (_seen.has(k)) continue;
    _seen.set(k, true);
    if (_seen.size > MESSAGES_IN.seen) _seen.delete(_seen.keys().next().value);
    const kept = { ...m, device: device ? String(device).slice(0, 60) : null };
    _recent.push(kept);
    out.push(kept);
  }
  _recent.sort((a, b) => a.at - b.at);
  if (_recent.length > MESSAGES_IN.keep) _recent.splice(0, _recent.length - MESSAGES_IN.keep);
  return out;
}

/** The messages of the last maxAgeMs, newest first. */
export function recentMessages(maxAgeMs = 24 * 3600_000, now = Date.now()) {
  return _recent.filter((m) => now - m.at < maxAgeMs).reverse();
}

/** Pure: "3 messages in the last hour: Alex on Discord (2), Mia on Instagram". '' when none. */
export function messagesLine(list) {
  if (!list.length) return '';
  const by = new Map();
  for (const m of list) {
    const k = `${m.sender || 'someone'} on ${m.app_name}`;
    by.set(k, (by.get(k) || 0) + 1);
  }
  const parts = [...by].map(([k, n]) => (n > 1 ? `${k} (${n})` : k));
  return `${list.length} message${list.length === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

// ── Which ones matter ────────────────────────────────────────────────────────────────────────

export const ABOUT = ['work', 'friend', 'life', 'nothing'];

/** Pure: what he is working on, from the project notes, for the judge. Short: the hub's model is small. */
export function workLines(notes, max = 1400) {
  if (!notes) return '';
  const out = [];
  for (const l of notes.waiting_on_owner || []) out.push(`- waiting on him: ${l}`);
  for (const l of notes.owner_waiting_on || []) out.push(`- he is waiting on: ${l}`);
  for (const p of notes.projects || []) out.push(`- project ${p.name}: ${String(p.summary || '').slice(0, 160)}`);
  let t = '';
  for (const l of out) { if (t.length + l.length > max) break; t += l + '\n'; }
  return t.trim();
}

/** Pure: the messages of one chat, new lines only, oldest first, as the judge reads them. */
export function chatText(list, max = 1200) {
  const lines = list.map((m) => `${m.sender || 'Someone'}: ${m.text}`);
  let t = lines.join('\n');
  if (t.length > max) t = '...' + t.slice(t.length - max);
  return t;
}

/**
 * Pure: the question to the hub's model about one chat's new lines. Worded for the hub's model with
 * thinking off (the way llm.js calls it): the form first, kinds spelled out, two example lines. Dec 10,
 * pan-gemma-r4, 5 made-up messages: about 2 s each; matters or not right 5 of 5; the kind (friend or
 * life) and the project name were the weak part, so a project name is kept only when it is one of his.
 */
export function judgePrompt(list, work, known = '') {
  const m = list[list.length - 1];
  const where = m.conversation && m.conversation !== m.sender ? ` (${m.group ? 'group' : 'chat'} "${m.conversation}")` : '';
  return [
    'Sort a message he got. Reply with ONE line only, exactly in this form:',
    'KIND | PROJECT | REASON',
    '',
    'KIND is one of:',
    'work = about one of his projects below, or from someone in the waiting lines',
    'friend = a person writing to him personally (an invite, a chat, news), not about his projects',
    'life = his own errands: bills, appointments, deliveries, plans',
    'nothing = ads, sales, sign-in codes, automatic notices, chatter not meant for him',
    'PROJECT = for work, the name of the project from the list below, otherwise -',
    'REASON = what the message is about, at most 12 words. Describe it; do not answer it',
    '',
    work ? `His projects and who is waiting:\n${work}` : 'His project list is empty.',
    '',
    `The message${list.length > 1 ? 's' : ''}, on ${m.app_name}${where}:`,
    chatText(list),
    ...(known ? [known] : []),
    '',
    'Examples of the form:',
    'friend | - | Mia asks if he is coming to dinner',
    'work | Robot arm | the motor supplier sent the price',
    '',
    'Your line:',
  ].join('\n');
}

/** Pure: the project name only when it is one of his (the model makes names up), else null. */
export function hisProject(name, notes) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  const p = (notes?.projects || []).find((x) => String(x.name || '').toLowerCase() === n)
    || (notes?.projects || []).find((x) => { const k = String(x.name || '').toLowerCase(); return k.length > 2 && (n.includes(k) || k.includes(n)); });
  return p ? p.name : null;
}

/** Pure: the model's answer as { about, project, why }, or null when it is not one. */
export function parseJudge(raw) {
  const line = String(raw || '').split('\n').map((l) => l.trim().replace(/^[*`"]+|[*`"]+$/g, '')).find((l) => l.includes('|')) || '';
  const [a, p, ...w] = line.split('|').map((x) => x.trim());
  const about = String(a || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!ABOUT.includes(about)) return null;
  const project = about === 'work' && p && p !== '-' ? p.slice(0, 60) : null;
  return { about, project, why: w.join(' ').replace(/\s+/g, ' ').slice(0, 120) };
}

/** Pure: new messages in chats: one group per app and chat (a one to one chat is its sender). */
export function byChat(list) {
  const g = new Map();
  for (const m of list) {
    const k = `${m.app}|${m.conversation || m.sender}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(m);
  }
  return [...g.values()];
}

/** The hub's own model for background reading ('ollama:...' or 'reader:...'), or '' when there is none. */
function ownModel(read) {
  const w = String(read('voice_world_model') || '').replace(/^"|"$/g, '').trim();
  if (w.startsWith('bench=')) return '';
  return /^(?:ollama|reader):\S+$/.test(w) ? w : '';
}

const QUIET_MS = 8000;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitQuiet() {
  while (Date.now() - (globalThis.__panLastVoiceAt || 0) < QUIET_MS || (globalThis.__panTurnsRunning || 0) > 0) await delay(1000);
}

let _judging = Promise.resolve();
/**
 * Judges the new messages, one chat at a time, in the background. deps (for the tests):
 *   ask(prompt, model) -> text; read(key) -> setting value; notes() -> project notes; onPick(m, j, chat);
 *   onJudged(chat, j) for every chat, j null when the model gave no answer;
 *   whoIs(m) -> the name he uses for the sender (known-people.js), or '' (board 1368).
 */
export function judgeLater(fresh, deps) {
  const chats = byChat(fresh);
  if (!chats.length) return _judging;
  _judging = _judging.then(async () => {
    const model = ownModel(deps.read);
    if (!model) return;
    let work = '';
    let notes = null;
    try { notes = deps.notes(); work = workLines(notes); } catch {}
    for (const chat of chats) {
      if (!deps.noWait) await waitQuiet();
      let j = null;
      let known = '';
      try {
        const names = [...new Set(chat.map((m) => { const n = deps.whoIs?.(m); return n ? (n.toLowerCase() === String(m.sender).toLowerCase() ? n : `${m.sender} is ${n}`) : ''; }).filter(Boolean))];
        if (names.length) known = `He knows the sender: ${names.join('; ')}.`;
      } catch {}
      try { j = parseJudge(await deps.ask(judgePrompt(chat, work, known), model)); } catch (e) { console.warn('[messages] judge:', e.message); }
      if (j) j.project = hisProject(j.project, notes);
      for (const m of chat) m.judged = j || { about: 'unknown', project: null, why: '' };
      try { deps.onJudged?.(chat, j); } catch {}
      if (j && j.about !== 'nothing') { try { deps.onPick?.(chat[chat.length - 1], j, chat); } catch {} }
    }
  }).catch(() => {});
  return _judging;
}

/** The picks of the last maxAgeMs, newest first: the messages that matter to him. */
export function recentPicks(maxAgeMs = 24 * 3600_000, now = Date.now()) {
  return recentMessages(maxAgeMs, now).filter((m) => m.judged && m.judged.about !== 'nothing' && m.judged.about !== 'unknown');
}

/** For the tests. */
export function _resetMessages() { _recent.length = 0; _seen.clear(); _judging = Promise.resolve(); }

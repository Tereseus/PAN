// The talk sheet (board 1206, the owner Dec 3: "make the conversation be a program... the LLM just
// kind of works on top of that"). One sheet per device and talk: what the talk is about, what he
// told ΠAN (each fact with a version), his open question, what ΠAN said last, where he corrected ΠAN,
// and the topics left earlier. A program keeps it; the model that writes the reply only reads it.
//
// Ideas taken from (docs/research/conversation-programs.md): Letta's labelled blocks with size
// limits, always in the same order; Ping-Ponder's version on every fact, so a reply drafted before
// a correction is thrown away; Bot Framework's stack of topics left open.
//
// Kept in memory and in one small file per device in the data dir (talk-sheets/). The words are
// never written to the console.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { getDataDir } from '../platform.js';

// Size limits per block: the brief stays short, and its start stays the same from turn to turn so a
// model that keeps what it read reads only the new part.
export const LIMITS = { topic: 120, facts: 6, fact: 160, question: 240, said: 240, corrections: 3, correction: 200, earlier: 2 };
// A talk ends after this much quiet; the next line starts a fresh sheet.
export const QUIET_MS = 10 * 60_000;
// Two facts this close in meaning are one fact said again or changed: the new words replace the old
// and its version goes up. Below this they are two facts.
export const SAME_FACT = 0.8;

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

export function newSheet(device = '', now = Date.now()) {
  return { device: String(device || ''), talk: `${now.toString(36)}`, started: now, at: now, v: 0, factsV: 0,
    topic: '', topicVec: null, facts: [], question: '', said: '', corrections: [], earlier: [], turns: 0 };
}

/**
 * His fact into the sheet. A fact close in meaning to one already there replaces it and bumps both
 * its version and the sheet's facts version (a reply drafted on the old one is stale). vec and cos
 * are optional: with no vectors every fact is new. Returns the fact.
 */
export function addFact(sheet, text, { turn = '', vec = null, cos = null, now = Date.now(), home = false } = {}) {
  const t = clip(text, LIMITS.fact);
  if (!t) return null;
  let best = null, bs = -1;
  if (vec && cos) for (const f of sheet.facts) { if (!f.vec) continue; const s = cos(vec, f.vec); if (s > bs) { bs = s; best = f; } }
  sheet.v++; sheet.at = now;
  if (best && bs >= SAME_FACT) {
    if (best.text !== t) { best.text = t; best.v++; best.turn = turn; sheet.factsV++; }
    best.vec = vec || best.vec;
    best.home = !!(best.home || home);
    return best;
  }
  // home: it came from a line that read as private (smart-more.js lineKind), so it stays on the hub.
  const f = { id: (sheet.facts.reduce((m, x) => Math.max(m, x.id), 0) || 0) + 1, text: t, v: 1, turn, vec: vec || null, ...(home ? { home: true } : {}) };
  sheet.facts.push(f);
  while (sheet.facts.length > LIMITS.facts) sheet.facts.shift();
  sheet.factsV++;
  return f;
}

export function setQuestion(sheet, text, now = Date.now()) { sheet.question = clip(text, LIMITS.question); sheet.v++; sheet.at = now; }
export function setTopic(sheet, text, vec = null, now = Date.now()) { sheet.topic = clip(text, LIMITS.topic); if (vec) sheet.topicVec = vec; sheet.v++; sheet.at = now; }
export function noteSaid(sheet, text) { const t = clip(text, LIMITS.said); if (t && t !== sheet.said) { sheet.said = t; sheet.v++; } }

/** He corrected ΠAN: kept (the last few), and every draft from before is stale. */
export function addCorrection(sheet, text, { turn = '', now = Date.now(), home = false } = {}) {
  const t = clip(text, LIMITS.correction);
  if (!t) return;
  sheet.corrections.push({ text: t, turn, ...(home ? { home: true } : {}) });
  while (sheet.corrections.length > LIMITS.corrections) sheet.corrections.shift();
  sheet.factsV++; sheet.v++; sheet.at = now;
}

/** A reply drafted at draftV is stale once a correction or a changed fact has landed since. */
export const staleDraft = (sheet, draftV) => !!sheet && Number.isFinite(draftV) && sheet.factsV !== draftV;

/** The talk moved far from its topic: the old topic and its facts wait on the stack, fresh blocks. */
export function shiftTopic(sheet, now = Date.now()) {
  if (sheet.topic || sheet.facts.length) {
    sheet.earlier.unshift({ topic: sheet.topic, topicVec: sheet.topicVec, facts: sheet.facts, question: sheet.question });
    while (sheet.earlier.length > LIMITS.earlier) sheet.earlier.pop();
  }
  sheet.topic = ''; sheet.topicVec = null; sheet.facts = []; sheet.question = ''; sheet.corrections = [];
  sheet.v++; sheet.factsV++; sheet.at = now;
}

/** Back to an earlier topic: the nearest by meaning (or the last one) comes off the stack. */
export function resumeTopic(sheet, { vec = null, cos = null, now = Date.now() } = {}) {
  if (!sheet.earlier.length) return false;
  let i = 0;
  if (vec && cos) { let bs = -2; sheet.earlier.forEach((e, j) => { if (e.topicVec) { const s = cos(vec, e.topicVec); if (s > bs) { bs = s; i = j; } } }); }
  const e = sheet.earlier.splice(i, 1)[0];
  if (sheet.topic || sheet.facts.length) sheet.earlier.unshift({ topic: sheet.topic, topicVec: sheet.topicVec, facts: sheet.facts, question: sheet.question });
  while (sheet.earlier.length > LIMITS.earlier) sheet.earlier.pop();
  sheet.topic = e.topic; sheet.topicVec = e.topicVec; sheet.facts = e.facts || []; sheet.question = e.question || '';
  sheet.v++; sheet.factsV++; sheet.at = now;
  return true;
}

/**
 * The sheet as labelled blocks, always in this order (Letta's blocks): an empty block is left out.
 * Facts are numbered so a check can name one. outside: for a model off the hub (the person's smart
 * model planning the sheet), facts and corrections from a line that read as private are left out.
 */
export function render(sheet, { outside = false } = {}) {
  if (!sheet) return '';
  const out = [];
  const facts = outside ? sheet.facts.filter((f) => !f.home) : sheet.facts;
  const corrections = outside ? sheet.corrections.filter((c) => !c.home) : sheet.corrections;
  if (sheet.topic) out.push(`Topic: ${sheet.topic}`);
  if (facts.length) out.push(`What he told you (true; never argue with these):\n${facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n')}`);
  if (sheet.question) out.push(`His open question: ${sheet.question}`);
  if (sheet.said) out.push(`What you said last: ${sheet.said}`);
  if (corrections.length) out.push(`Where he corrected you:\n${corrections.map((c) => `- ${c.text}`).join('\n')}`);
  if (sheet.earlier.length && sheet.earlier[0].topic) out.push(`Earlier topic: ${sheet.earlier[0].topic}`);
  return out.join('\n');
}

// ---- Keeping sheets: one per device, in memory and on disk ----

const _sheets = new Map();
const _dir = () => join(getDataDir(), 'talk-sheets');
const _file = (device) => join(_dir(), `${String(device || 'none').replace(/[^\w.-]+/g, '_').slice(0, 80)}.json`);
const _forDisk = (s) => JSON.stringify({ ...s, topicVec: null, facts: s.facts.map((f) => ({ ...f, vec: null })), earlier: s.earlier.map((e) => ({ ...e, topicVec: null, facts: (e.facts || []).map((f) => ({ ...f, vec: null })) })) });

/** His sheet for this device: the one in memory, else the one on disk, else fresh; fresh after a long quiet. */
export function sheetFor(device, now = Date.now()) {
  let s = _sheets.get(device);
  if (!s) {
    try { const f = _file(device); if (existsSync(f)) s = JSON.parse(readFileSync(f, 'utf8')); } catch { s = null; }
  }
  if (!s || now - (s.at || 0) > QUIET_MS) s = newSheet(device, now);
  _sheets.set(device, s);
  return s;
}

/** A fresh sheet now (mute, a new talk). */
export function endTalk(device) { const s = newSheet(device); _sheets.set(device, s); saveSheet(s); return s; }

export function saveSheet(sheet) {
  if (!sheet?.device) return;
  try { mkdirSync(_dir(), { recursive: true }); writeFileSync(_file(sheet.device), _forDisk(sheet)); } catch {}
}

export const _forTests = { _sheets };

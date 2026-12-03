// The conversation program (board 1206, the owner Dec 3: "make the conversation be a program...
// the LLM just kind of works on top of that"). Every turn:
//   1. his line goes on the talk sheet (sheet.js) and the move is picked by meaning (moves.js):
//      ΠAN's last line and his line read together as a pair, so "you got it wrong", "say that again"
//      and "back to the boat plan" can be told apart;
//   2. AFTER the reply (talkSheetAfter, called when the turn ends) a model writes one command line
//      (the move, the topic, the facts he gave, his open question) and plain code puts it on the
//      sheet for the next turns. A line that reads as nothing private (smart-more.js lineKind) is
//      planned by his own smart model kept open (smart-ready.js), else by the hub model. The turn
//      itself never waits for it;
//   3. when the program acts, the model that writes the words gets a short brief (brief.js) and only
//      says the move; a reply that goes against what he told ΠAN is written again once (check.js).
// Plan and bench: docs/TALK-SHEET-PLAN.md. Research: docs/research/conversation-programs.md.
//
// Setting voice_talk_sheet: '' off; 'shadow' = keep the sheet and record the move (voice-timing
// stages talk_sheet and talk_sheet_plan), act on nothing; 'bench' = devices ending in -bench get
// replies from it; 'on' = every device. The hub model: setting voice_talk_sheet_model, else
// voice_world_model. The words he says are never written to the console.

import { get } from '../db.js';
import { lineVector } from '../meaning-gate.js';
import { classScores } from '../project-focus.js';
import { cosineSimilarity } from '../memory/embeddings.js';
import { askAI, askAIStream } from '../llm.js';
import { askAIStreamWithFallback } from '../llm-fallback.js';
import { recordTiming } from '../voice-timing.js';
import { readyFor } from '../smart-ready.js';
import { smartModel } from '../smart-model-pick.js';
import { lineKind } from '../smart-more.js';
import { sheetFor, saveSheet, render, addFact, setQuestion, setTopic, noteSaid, addCorrection, shiftTopic, resumeTopic, staleDraft } from './sheet.js';
import { MOVE_SET, prepareMoves, moveFromScores, parseCommand, commandPrompt, MOVE_BAR, READER_BAR, moveReader, readerScores } from './moves.js';
import { buildBrief } from './brief.js';
import { contradicts } from './check.js';

// The moves the program answers itself when it acts: the ones about the talk itself, where the
// sheet knows what the other roads do not. Bench, Dec 3 (docs/TALK-SHEET-PLAN.md): answering
// every move itself lost to the roads as they are (judged 11 better, 21 worse, 17 the same, and 2 to
// 3 s slower), so answer, clarify and smart_model stay with those roads, look_up with the lookup
// road and stay_quiet with the quiet gate.
export const ACT_MOVES = new Set(['fix_my_mistake', 'back_to_topic', 'repeat']);
const COMMAND_MS = 12000;
// A new topic this far in meaning from the sheet's topic puts the old one on the stack.
export const TOPIC_FAR = 0.45;
// The caller name the smart model's kept-open program answers (smart-ready.js readyFor: voice callers).
export const PLAN_CALLER = 'router-talk-sheet-plan';

// Without the move reader, the move labels are read (and embedded the first time) a minute after boot
// when the talk sheet is on in any form, so the first line of a talk has them.
setTimeout(() => { if (talkSheetMode('') && !moveReader()) prepareMoves(); }, 60_000).unref?.();

const setting = (k) => { try { return String(get(`SELECT value FROM settings WHERE key = '${k}'`)?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; } };
const bench = (deviceId) => /-bench$/.test(String(deviceId || ''));

/** '' (off), 'shadow' (keep the sheet, act on nothing) or 'act'. */
export function talkSheetMode(deviceId) {
  // PAN_TALK_SHEET (a dev server's own bench, so two dev servers on one dev database do not change
  // each other's settings) comes before the setting.
  const v = String(process.env.PAN_TALK_SHEET || setting('voice_talk_sheet')).trim().toLowerCase();
  if (v === 'on' || v === 'all') return 'act';
  if (v === 'bench') return bench(deviceId) ? 'act' : 'shadow';
  if (v === 'shadow') return 'shadow';
  return '';
}

/** The hub model that plans a private line and writes the check: from settings, never a name in code. */
export function smallModel() {
  for (const k of ['voice_talk_sheet_model', 'voice_world_model']) {
    const m = setting(k).replace(/^bench=/, '');
    if (/^(?:ollama|reader):\S+$/.test(m)) return m;
  }
  return '';
}

/** His and ΠAN's lines from the voice history ("You: ..." / "PAN: ..."), the last n. */
export function lastLines(history, n = 6) {
  return String(history || '').split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Recent conversation:').slice(-n).join('\n');
}
/** ΠAN's last line in the history, without the label. */
export function lastPanLine(history) {
  const ls = String(history || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = ls.length - 1; i >= 0; i--) { const m = ls[i].match(/^PAN:\s*(.+)$/); if (m) return m[1]; }
  return '';
}

/** The command line's results onto the sheet: facts (one fact said again replaces itself), question, topic. */
export async function applyCommand(sheet, c, { turn = '', home = false } = {}) {
  if (!c) return;
  if (c.topic && c.topic !== sheet.topic) {
    const tv = await lineVector(c.topic, 2500);
    if (sheet.topic && sheet.topicVec && tv && cosineSimilarity(tv, sheet.topicVec) < TOPIC_FAR) shiftTopic(sheet);
    setTopic(sheet, c.topic, tv);
  }
  for (const f of c.facts.slice(0, 3)) addFact(sheet, f, { turn, vec: await lineVector(f, 2500), cos: cosineSimilarity, home });
  if (c.question) setQuestion(sheet, c.question);
  saveSheet(sheet);
}

/**
 * Pure: the move. The reader (move-reader.json) reads his line with ΠAN's last line when there is one
 * (by 'pair') or alone (by 'reader'); without the reader, the nearest labelled line (by 'line').
 * Returns { move, sure, s, margin, by }.
 */
export function pickMove({ lineVec = null, panVec = null, reader = null, lineRefs = null, cos = cosineSimilarity }) {
  const odds = lineVec && reader ? readerScores(reader, lineVec, panVec) : null;
  if (odds) return { ...moveFromScores(odds, READER_BAR), by: panVec ? 'pair' : 'reader' };
  if (lineVec && lineRefs) return { ...moveFromScores(classScores(lineVec, lineRefs, { cos }), MOVE_BAR), by: 'line' };
  return { move: '', sure: false, s: 0, margin: 0, by: 'none' };
}

// The planning waiting for each turn to end (talkSheetAfter), by turn id. Old ones are dropped.
const _pending = new Map();
const PENDING_MS = 3 * 60_000;
const keyOf = (context) => String(context?.turn_id || `dev:${context?.device_id || 'none'}`);
// Planning running per device: a new turn on that device stops it, so the hub model writing a
// command line never runs beside the next turn's answer.
const _planning = new Map();
// Only a line that reads as private stays home (smart-more.js lineKind: 'his'); world questions and
// short talk may be planned by his own smart model.
export const mayGoOut = (kind) => kind === 'world' || kind === 'talk';

/**
 * Start the turn: the sheet and the move. Returns a promise of the plan { mode, move, by, sure,
 * sheet, draftV, text } or null when off. Never throws, and starts no model: the command line is
 * written after the reply (talkSheetAfter).
 */
export function talkSheetStart(text, context = {}) {
  const mode = talkSheetMode(context.device_id);
  if (!mode) return null;
  const t0 = Date.now();
  const device = String(context.device_id || 'none');
  const turn = context.turn_id || '';
  _planning.get(device)?.abort();
  const sheet = sheetFor(device);
  sheet.turns++;
  const said = lastPanLine(context.conversation_history);
  if (said) noteSaid(sheet, said);
  // Private or not, by meaning (the same embedding as the other checks on this line): it decides
  // who may plan the line after the reply, and keeps its facts on the hub.
  const kindP = lineKind(text).catch(() => 'his');
  const pending = { text, history: context.conversation_history || '', sheet, kindP, turn, device, at: t0, move: '' };
  _pending.set(keyOf(context), pending);
  for (const [k, p] of _pending) if (t0 - p.at > PENDING_MS) _pending.delete(k);
  return (async () => {
    const reader = moveReader();
    if (!reader && !MOVE_SET?.refs()) prepareMoves();
    // Both lines' embeddings are shared with the other checks for a minute (meaning-gate.js lineVector).
    const [lineVec, panVec] = await Promise.all([lineVector(text, 2500), said ? lineVector(said, 2500) : null]);
    const pick = pickMove({ lineVec, panVec, reader, lineRefs: MOVE_SET?.refs() });
    pending.move = pick.move;
    if (pick.sure && pick.move === 'fix_my_mistake') addCorrection(sheet, text, { turn, home: !mayGoOut(await kindP) });
    if (pick.sure && pick.move === 'back_to_topic') resumeTopic(sheet, { vec: lineVec, cos: cosineSimilarity });
    saveSheet(sheet);
    const plan = { mode, move: pick.move, by: pick.by, sure: pick.sure, s: pick.s, margin: pick.margin, sheet, draftV: sheet.factsV, text, talk: lastLines(context.conversation_history, 4), t0 };
    try {
      recordTiming({ turn, device, stage: 'talk_sheet', mode, move: plan.move, by: plan.by, sure: plan.sure, s: Math.round((plan.s || 0) * 1000) / 1000, margin: Math.round((plan.margin || 0) * 1000) / 1000,
        facts: sheet.facts.length, corrections: sheet.corrections.length, v: sheet.v, ms: Date.now() - t0 });
    } catch {}
    console.log(`[talk-sheet] ${mode}: ${plan.move || 'no move'} by ${plan.by}${plan.sure ? '' : ' (unsure)'}, ${sheet.facts.length} facts, ${Date.now() - t0} ms`);
    return plan;
  })().catch(() => null);
}

/**
 * The turn has ended (router.js routeStream): the command line for it is written now, in the
 * background, and lands on the sheet for the next turns. A line that reads as nothing private goes
 * to his own smart model when its kept-open program is free (smart-ready.js), with only the sheet's
 * outside blocks; else the hub model. Never throws; returns the work's promise (tests and benches).
 */
export function talkSheetAfter(context = {}) {
  const k = keyOf(context);
  const p = _pending.get(k);
  if (!p) return Promise.resolve(null);
  _pending.delete(k);
  const t0 = Date.now();
  const stop = new AbortController();
  _planning.get(p.device)?.abort();
  _planning.set(p.device, stop);
  return (async () => {
    const kind = await p.kindP;
    if (stop.signal.aborted) throw new Error('a new turn began first');
    const smart = smartModel();
    const outside = mayGoOut(kind) && !!smart && !!readyFor(smart, PLAN_CALLER);
    const prompt = commandPrompt(render(p.sheet, { outside }), lastLines(p.history), p.text);
    let raw = '', by = 'none';
    if (outside) {
      by = 'smart';
      for await (const c of askAIStream(prompt, { model: smart, caller: PLAN_CALLER, maxTokens: 120, timeout: COMMAND_MS, temperature: 0, signal: stop.signal })) raw += c;
    } else {
      const small = smallModel();
      if (!small) return null;
      by = 'hub';
      for await (const c of askAIStream(prompt, { model: small, timeout: COMMAND_MS, maxTokens: 120, caller: 'talk-sheet', _skipAnonymize: true, temperature: 0, signal: stop.signal })) raw += c;
    }
    // A dev server's bench with made-up lines only: never set where his real lines run.
    if (process.env.PAN_TALK_SHEET_DEBUG) console.log(`[talk-sheet] command raw: ${JSON.stringify(raw).slice(0, 400)}`);
    const c = parseCommand(raw);
    const home = !mayGoOut(kind);
    // The command line saw a correction the pair did not: kept, so the next reply knows.
    if (c.move === 'fix_my_mistake' && p.move !== 'fix_my_mistake') addCorrection(p.sheet, p.text, { turn: p.turn, home });
    await applyCommand(p.sheet, c, { turn: p.turn, home });
    try { recordTiming({ turn: p.turn, device: p.device, stage: 'talk_sheet_plan', by, kind, move: c.move, pair_move: p.move, facts: c.facts.length, topic: !!c.topic, question: !!c.question, ms: Date.now() - t0 }); } catch {}
    console.log(`[talk-sheet] planned by ${by} in ${Date.now() - t0} ms: ${c.move || 'no move'} (pair ${p.move || 'none'}), ${c.facts.length} facts${c.topic ? ', a topic' : ''}${c.question ? ', a question' : ''}`);
    return c;
  })().catch((e) => {
    const why = stop.signal.aborted ? 'stopped: a new turn began' : `failed: ${String(e?.message || e).slice(0, 120)}`;
    try { recordTiming({ turn: p.turn, device: p.device, stage: 'talk_sheet_plan', by: 'none', stopped: stop.signal.aborted, ms: Date.now() - t0 }); } catch {}
    console.log(`[talk-sheet] planning ${why} after ${Date.now() - t0} ms`);
    return null;
  }).finally(() => { if (_planning.get(p.device) === stop) _planning.delete(p.device); });
}

/** Whether the program answers this turn itself: a sure move about the talk, from the pair. */
export const talkSheetActs = (plan) => !!plan && plan.mode === 'act' && plan.sure && ACT_MOVES.has(plan.move) && !(plan.move === 'repeat' && !plan.sheet.said);

async function collect(stream) { let s = ''; for await (const c of stream) s += c; return s.trim(); }

/**
 * The reply's words as a plain text stream (router.js wraps it with plainAsReply). models: { hub,
 * smart } (smart only when the line may leave the house); opts: the router's stream options.
 * repeat says ΠAN's last line again. With facts on the sheet the reply is written whole, checked
 * against them and written again once if it goes against one or a correction landed meanwhile.
 */
export async function* talkSheetReply(plan, { hub = '', smart = '', opts = {} } = {}) {
  const { sheet, move, text } = plan;
  const t0 = Date.now();
  const note = (f) => { try { recordTiming({ turn: opts.turn_id || '', device: sheet.device, stage: 'talk_sheet_reply', move, ...f, ms: Date.now() - t0 }); } catch {} };
  if (move === 'repeat' && sheet.said) { note({ model: 'none' }); yield sheet.said; return; }
  const useSmart = move === 'smart_model' && !!smart;
  const chain = [useSmart ? smart : hub, useSmart ? hub : ''].filter(Boolean);
  if (!chain.length) { note({ model: 'none', missing: true }); return; }
  const o = { ...opts, chain, _skipAnonymize: !useSmart, caller: 'router-talk-sheet' };
  delete o.turn_id;
  const facts = sheet.facts.slice();
  const brief = buildBrief({ sheet, line: text, move, talk: plan.talk });
  if (!facts.length) {
    // Nothing he told ΠAN to go against: the words go out as they come.
    yield* askAIStreamWithFallback(brief, o);
    note({ model: chain[0], streamed: true });
    return;
  }
  let reply = await collect(askAIStreamWithFallback(brief, o));
  const small = smallModel();
  const ask = small ? (p) => askAI(p, { model: small, maxTokens: 8, timeout: 3000, caller: 'talk-sheet-check', _skipAnonymize: true, temperature: 0 }).then((r) => (typeof r === 'string' ? r : r?.text || '')) : null;
  const chk = await contradicts({ facts, reply, ask });
  const stale = staleDraft(sheet, plan.draftV);
  let redo = false;
  if (chk.bad || stale) {
    const f = chk.fact ? facts[chk.fact - 1]?.text : sheet.facts[sheet.facts.length - 1]?.text;
    const again = await collect(askAIStreamWithFallback(buildBrief({ sheet, line: text, move, talk: plan.talk, redo: f || 'a fact he gave' }), o)).catch(() => '');
    if (again) { reply = again; redo = true; }
  }
  note({ model: chain[0], checked: true, bad: !!chk.bad, stale, redo, check_ms: chk.ms || 0 });
  if (reply) yield reply;
}

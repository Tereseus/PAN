// The conversation program (board 1206, the owner Dec 3: "make the conversation be a program...
// the LLM just kind of works on top of that"). Every turn:
//   1. his line goes on the talk sheet (sheet.js) and the move is picked by meaning (moves.js);
//   2. in the background the small model writes one command line (the move, the topic, the facts
//      he gave, his open question) and plain code puts it on the sheet for this and the next turns;
//   3. when the program acts, the model that writes the words gets a short brief (brief.js) and only
//      says the move; a reply that goes against what he told ΠAN is written again once (check.js).
// Plan and bench: docs/TALK-SHEET-PLAN.md. Research: docs/research/conversation-programs.md.
//
// Setting voice_talk_sheet: '' off; 'shadow' = keep the sheet and record the move (voice-timing
// stage talk_sheet), act on nothing; 'bench' = devices ending in -bench get replies from it; 'on'
// = every device. The small model: setting voice_talk_sheet_model, else voice_world_model.
// The words he says are never written to the console.

import { get } from '../db.js';
import { lineVector } from '../meaning-gate.js';
import { classScores } from '../project-focus.js';
import { cosineSimilarity } from '../memory/embeddings.js';
import { askAI } from '../llm.js';
import { askAIStreamWithFallback } from '../llm-fallback.js';
import { recordTiming } from '../voice-timing.js';
import { sheetFor, saveSheet, render, addFact, setQuestion, setTopic, noteSaid, addCorrection, shiftTopic, resumeTopic, staleDraft } from './sheet.js';
import { MOVE_SET, prepareMoves, moveFromScores, parseCommand, commandPrompt } from './moves.js';
import { buildBrief } from './brief.js';
import { contradicts } from './check.js';

// The moves the program answers itself when it acts: the ones about the talk itself, where the
// sheet knows what the other roads do not. Bench, Dec 3 (docs/TALK-SHEET-PLAN.md): answering
// every move itself lost to the roads as they are (judged 11 better, 21 worse, 17 the same, and 2 to
// 3 s slower), so answer, clarify and smart_model stay with those roads, look_up with the lookup
// road and stay_quiet with the quiet gate.
export const ACT_MOVES = new Set(['fix_my_mistake', 'back_to_topic', 'repeat']);
// How long a move waits for the command line. It acts only when the nearest move by meaning and the
// command line agree (repeat by meaning alone took 22 of 62 bench lines).
export const UNSURE_WAIT_MS = 1800;
export const AGREE_WAIT_MS = 3500;
const COMMAND_MS = 9000;
const COLD_WAIT_MS = 4000;
// A new topic this far in meaning from the sheet's topic puts the old one on the stack.
export const TOPIC_FAR = 0.45;

// The move labels are read (and embedded the first time) a minute after boot when the talk sheet is
// on in any form, so the first line of a talk has them.
setTimeout(() => { if (talkSheetMode('')) prepareMoves(); }, 60_000).unref?.();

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

/** The small model that writes the command line and the check: from settings, never a name in code. */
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The command line's results onto the sheet: facts (one fact said again replaces itself), question, topic. */
export async function applyCommand(sheet, c, { turn = '' } = {}) {
  if (!c) return;
  if (c.topic && c.topic !== sheet.topic) {
    const tv = await lineVector(c.topic, 2500);
    if (sheet.topic && sheet.topicVec && tv && cosineSimilarity(tv, sheet.topicVec) < TOPIC_FAR) shiftTopic(sheet);
    setTopic(sheet, c.topic, tv);
  }
  for (const f of c.facts.slice(0, 3)) addFact(sheet, f, { turn, vec: await lineVector(f, 2500), cos: cosineSimilarity });
  if (c.question) setQuestion(sheet, c.question);
  saveSheet(sheet);
}

/**
 * Start the turn: the sheet, the move, the command line in the background. Returns a promise of the
 * plan { mode, move, by, sure, sheet, draftV, text } or null when off. Never throws.
 */
export function talkSheetStart(text, context = {}) {
  const mode = talkSheetMode(context.device_id);
  if (!mode) return null;
  const t0 = Date.now();
  const device = String(context.device_id || 'none');
  const turn = context.turn_id || '';
  const sheet = sheetFor(device);
  sheet.turns++;
  const said = lastPanLine(context.conversation_history);
  if (said) noteSaid(sheet, said);
  const small = smallModel();
  const cmdP = small
    ? askAI(commandPrompt(render(sheet), lastLines(context.conversation_history), text), { model: small, timeout: COMMAND_MS, maxTokens: 120, caller: 'talk-sheet', _skipAnonymize: true, temperature: 0 })
      .then((out) => {
        const raw = typeof out === 'string' ? out : out?.text || out?.response || '';
        // A dev server's bench with made-up lines only: never set where his real lines run.
        if (process.env.PAN_TALK_SHEET_DEBUG) console.log(`[talk-sheet] command raw: ${JSON.stringify(raw).slice(0, 400)}`);
        const c = parseCommand(raw);
        console.log(`[talk-sheet] command in ${Date.now() - t0} ms: ${c.move || 'no move'}, ${c.facts.length} facts${c.topic ? ', a topic' : ''}${c.question ? ', a question' : ''}`);
        return c;
      })
      .catch((e) => { console.log(`[talk-sheet] command failed in ${Date.now() - t0} ms: ${String(e?.message || e).slice(0, 120)}`); return null; })
    : Promise.resolve(null);
  const appliedP = cmdP.then((c) => applyCommand(sheet, c, { turn })).catch(() => {});
  // The first line of a talk with talk before it (after a restart or a long quiet the history is
  // still there): the sheet is filled from that talk before the reply is written.
  const cold = sheet.turns === 1 && !!lastLines(context.conversation_history);
  return (async () => {
    const v = await lineVector(text, 2500);
    if (!v) console.log(`[talk-sheet] no embedding of the line in ${Date.now() - t0} ms`);
    const refs = MOVE_SET?.refs();
    if (!refs) prepareMoves();
    let pick = v && refs ? moveFromScores(classScores(v, refs, { cos: cosineSimilarity })) : { move: '', sure: false, s: 0, margin: 0 };
    let by = pick.move ? 'meaning' : 'none';
    // Only a sure move the program would act on waits, for the command line to agree (and, on the
    // first line of a talk, for the sheet to fill). Every other line goes on at once: the turn waits
    // for nothing it will not use (bench, Dec 3: waiting on every line cost 2 to 3 s).
    const mayAct = mode === 'act' && ACT_MOVES.has(pick.move) && pick.sure;
    if (cold && mayAct) await Promise.race([appliedP, sleep(COLD_WAIT_MS)]);
    const wait = mayAct ? AGREE_WAIT_MS : mode === 'shadow' && !pick.sure ? UNSURE_WAIT_MS : 0;
    const c = wait ? await Promise.race([cmdP, sleep(wait).then(() => null)]) : null;
    const agree = !!c?.move && c.move === pick.move;
    if (!pick.sure && c?.move && !agree) { by = 'command'; pick = { ...pick, move: c.move }; }
    if (pick.move === 'fix_my_mistake') addCorrection(sheet, text, { turn });
    if (pick.move === 'back_to_topic') resumeTopic(sheet, { vec: v, cos: cosineSimilarity });
    saveSheet(sheet);
    const plan = { mode, move: pick.move, by, agree, sure: pick.sure, s: pick.s, margin: pick.margin, sheet, draftV: sheet.factsV, text, talk: lastLines(context.conversation_history, 4), t0 };
    try {
      recordTiming({ turn, device, stage: 'talk_sheet', mode, move: plan.move, by, agree, sure: plan.sure, s: Math.round((plan.s || 0) * 1000) / 1000, margin: Math.round((plan.margin || 0) * 1000) / 1000,
        cold, facts: sheet.facts.length, corrections: sheet.corrections.length, v: sheet.v, ms: Date.now() - t0 });
    } catch {}
    console.log(`[talk-sheet] ${mode}: ${plan.move || 'no move'} by ${by}${plan.sure ? '' : ' (unsure)'}${agree ? ', the command agrees' : ''}, ${sheet.facts.length} facts, ${Date.now() - t0} ms`);
    return plan;
  })().catch(() => null);
}

/** Whether the program answers this turn itself. */
export const talkSheetActs = (plan) => !!plan && plan.mode === 'act' && plan.agree && ACT_MOVES.has(plan.move) && !(plan.move === 'repeat' && !plan.sheet.said);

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

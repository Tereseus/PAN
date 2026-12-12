// His smart model gets ΠAN's own acts and reads as tools (board 1250, the owner Dec 5). Until now it
// had one tool, search_memory, and told him it had no way to send to his ΠAN Claude thread and could
// not take another photo, though the hub does both from a voice line. His ask: give it every tool
// ΠAN has, so it works with what is already built instead of building it again.
//
// Each tool here calls the code the router's own path for that act already uses: the thread relay
// (thread-relay.js), the phone's camera (a camera:true reply, as camera-ask.js asks), timers and
// alarms (set_timer / set_alarm actions, as timer-ask.js sends), notes (his-reports.js noteRow),
// told rules (told-rules.js), the window titles the situation line reads (router.js
// screenTitlesNow) and Home Assistant (home-assistant.js). Nothing new is done.
//
// Who: the same key as search_memory (memory-tool.js), granted only on the owner's own turn at scrub
// level 'off'. The key carries its turn, so a tool acts for that turn: on that device, with that
// line and talk. A person's turn gets no key, so nothing changes for anyone else.
//
// Safety, by the rules ΠAN already has:
// - every tool that changes something goes through safety-gate.js actionGate: an explicit other
//   voice never acts, and on a turn that read outside text (a search result, a thread's answer, a
//   photo's words, any <outside> block in the prompt) nothing is done; the gate's own line says
//   what would have been done, and he asks for it himself (the read-back).
// - a test turn changes nothing (no thread send, no switch, nothing kept), and a Don't remember
//   turn keeps nothing.
// - nothing here sends a message or email to a person, buys, pays, deletes, or changes a security,
//   network or account setting by itself. The one way to do those, phone_commit (board 1326), never
//   acts at once: ΠAN's code asks him exactly what it will do and taps only on his yes.
// - every text returned is scrubbed of money and secret formats (memory-tool.js scrubSecrets).
// The words are never logged, only the tool and whether it acted.

import { SPOTS as SHOW_SPOTS } from './show-me-how.js';
import { turnOfKey, scrubSecrets } from './memory-tool.js';
import { actionGate } from './safety-gate.js';
import { riskyAct as riskyActLive } from './risk-ask.js';
// Tests set the risk decision directly (the live one reads meaning on the hub's embedder).
let riskyAct = riskyActLive;
export function _setRiskyForTests(fn) { riskyAct = fn || riskyActLive; }

// Outside text read on this turn, with its kind, so a held act can say in plain words what it was
// (Dec 8: 30 of 48 holds said 'kind not known'; smart-tools.js outsideWords).
function outsideIn(rec, kind) { rec.outside = true; rec.outsideFrom = [...new Set([...(rec.outsideFrom || []), kind])]; }
const out = (o) => ({ content: [{ type: 'text', text: scrubSecrets(typeof o === 'string' ? o : JSON.stringify(o)) }] });
const fail = (t) => ({ content: [{ type: 'text', text: scrubSecrets(t) }], isError: true });
const NO_KEY = 'Not available for this line.';
const ago = (t, now = Date.now()) => {
  const m = Math.round((now - Number(t || 0)) / 60_000);
  return !t ? 'unknown' : m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const log = (name, what) => console.log(`[smart-tools] ${name}: ${what}`);

/** The context actionGate reads, from a turn record. */
export function gateContext(rec) {
  return { person: rec.person ? {} : null, voice_his: rec.voice_his, wearer: rec.wearer, source: rec.source, device_id: rec.device_id, conversation_history: rec.history };
}

/**
 * Pure: null when the act may go ahead, else the refusal to hand back. action: an actionGate action
 * ({ intent: 'smart_tool', what } or { intent: 'home', target, action }).
 */
// A web search or page his smart model read on this turn (smart-ready.js, Dec 8) is outside text:
// a page could carry orders, so what changes something waits for his yes, like after any outside text.
function markWeb(rec) {
  try {
    const used = globalThis.__panToolsUsedIn?.(rec.turn_id) || [];
    if (used.some((u) => u.tool === 'WebSearch' || u.tool === 'WebFetch')) outsideIn(rec, 'web');
  } catch {}
}

export function gateFor(rec, action) {
  if (!rec) return NO_KEY;
  markWeb(rec);
  // His yes to ΠAN's own read-back of this very act (readBackTurn): the outside text in front of the
  // model no longer decides it, he did. Another voice and his line obeying a text still refuse.
  const g = actionGate(action, rec.text, gateContext(rec), { heldOutside: !!rec.outside && !rec.readBackYes });
  if (!g) return null;
  // Refused only because outside text was in front of the model (a photo's words, a screenshot, some
  // turns back too): the read-back (board 1296, the owner Dec 7). ΠAN's code holds this exact act and
  // asks him "Shall I ...?" itself after the reply; his yes does it. The model never words the question,
  // so text it read cannot make it ask one thing and do another.
  if (g.safety?.kind === 'outside_text' && !actionGate(action, rec.text, gateContext(rec))) {
    // The owner, Dec 8: a read he said yes to within 15 minutes is not asked again (same tool, same
    // computer); anything that changes something still is.
    if (approvedRecently(rec)) { log(rec._call?.name || 'act', 'outside text in front, but he said yes to this kind of read in the last 15 minutes'); return null; }
    const q = holdForYes(rec, action);
    const what = outsideWords(rec.outsideFrom);
    log(rec._call?.name || 'act', `held back: outside text in front of the model (${(rec.outsideFrom || []).join(', ') || 'kind not known'})${q ? ', read back for his yes' : ', no read-back'}`);
    if (q) return `Not done yet: it needs his yes first. Right after your reply ΠAN itself asks him: "${q}" and does it if he says yes. Say only, in a few words, that you need his yes for it. Do not word the question yourself and do not do it.`;
    // Car drive Dec 7: "text from a page is in our talk" meant nothing to him, and the model made up a
    // reason (his desktop's screen). Say what is actually there, in his words, and nothing else.
    return `${g.response} Not done, and asking again will not change it this turn. Tell him in one short plain sentence that you did not do it because ${what} is in front of you and you only act on that with his yes, and that he can do it himself. Do not guess any other reason, do not mention pages, screens or "the talk", and do not tell him to ask again.`;
  }
  return g.safety?.kind === 'outside_text'
    ? `${g.response} Not done. Say to him what you would do and that he should ask for it himself; do not do it this turn.`
    : `${g.response} Not done.`;
}

// ── His yes lasts 15 minutes for reads (the owner, Dec 8) ───────────────────
// "If I already gave you approval to read something and it's been less than 15 minutes, you don't need
// to ask me again for approval, unless there's something dangerous." Only acts that change nothing: a
// command the model says changes nothing, a file shown on his phone. Per device, tool and computer.
export const APPROVAL_MS = 15 * 60_000;
const approvals = new Map();   // device -> Map(key -> at)
const approvalKey = (name, args = {}) => {
  const reads = (name === 'computer_run' && String(args.changes || '').trim().toLowerCase() === 'no') || name === 'computer_show';
  return reads ? `${name}|${String(args.computer || '').trim().toLowerCase()}` : null;
};
/** He said yes to this act: a read of this kind on this computer goes without asking for 15 minutes. */
export function noteApproval(device, name, args, now = Date.now()) {
  const k = device && approvalKey(name, args);
  if (!k) return false;
  if (!approvals.has(device)) approvals.set(device, new Map());
  approvals.get(device).set(k, now);
  return true;
}
function approvedRecently(rec, now = Date.now()) {
  const call = rec?._call;
  const k = call && rec.device_id && approvalKey(call.name, call.args);
  const at = k ? approvals.get(rec.device_id)?.get(k) : null;
  return !!at && now - at < APPROVAL_MS;
}

// ── The read-back (board 1296) ─────────────────────────────────────────────
// One act held per device, waiting for his yes: the tool, its exact arguments and the question ΠAN
// asked. It lasts READ_BACK_MS; any other answer drops it.
const READ_BACK_MS = 3 * 60_000;
const READ_BACK_MAX = 220;   // a question longer than this is not read out: he could not check it
const heldActs = new Map();  // device -> { name, args, q, at, turn_id }
const askedIn = new Map();   // turn id -> the question to say after that turn's reply

/** Pure: what the outside text in front of the model was, in plain words, from the blocks' kinds. */
export function outsideWords(from = []) {
  const say = { 'his thread': 'an answer from your Claude thread', 'memory search': 'something from your memory search',
    camera: 'what a photo showed', screen: 'text read off a screen', screenshot: 'a screenshot',
    'web page': 'something from the web', web: 'something from the web', wikipedia: 'something from Wikipedia', browser: 'something from the web',
    computer: 'what a command on your computer printed' };
  const words = [...new Set((from || []).map((f) => say[f] || 'text from outside'))];
  if (!words.length) return 'text from outside';
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

// Pure: the start of a long text, cut at a word, to fit `room` chars with an ellipsis.
const clipWords = (s, room) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= room) return t;
  const cut = t.slice(0, Math.max(0, room - 1));
  const sp = cut.lastIndexOf(' ');
  return `${(sp > room * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:]+$/, '')}…`;
};

/** The question for a held act, by code from its arguments, or null. */
export function readBackQuestion(name, args = {}, action = {}) {
  // A phone commit (board 1326): the question is built by phone-use.js commitQuestion from the
  // button, the app and the typed text, all read by code.
  if (action.question) return action.question;
  if (name === 'send_to_thread') {
    // Car drive Dec 7: his reports run long, the whole text made the question too long to read out,
    // so no read-back was asked at all. The start of it, cut at a word, keeps it checkable by ear.
    // 60, not 110: Dec 7 the 110 took long enough to say that he gave up trying to answer over it.
    // The whole message is on his screen. 40 from Dec 8 (report 157): in the car he still had to hear
    // all of it, and its start was the model's own framing ("Said by voice while driving, Dec 8, ...").
    const head = `Shall I send this to your ${String(args.thread || '').trim()} thread: "`;
    return `${head}${clipWords(args.text, Math.min(40, READ_BACK_MAX - head.length - 2))}"?`;
  }
  if (name === 'computer_run') {
    // Built from the computer's name and the command itself, never the model's words about it; the
    // start of the command, cut at a word, so it can be checked by ear (the whole one is on his screen).
    const head = `Shall I run this on ${String(args.computer || 'your computer').trim()}: "`;
    return `${head}${clipWords(args.command, Math.min(70, READ_BACK_MAX - head.length - 2))}"?`;
  }
  if (action.intent === 'home') return `Shall I switch ${action.target || 'that'} ${action.action || ''}?`.replace(/\s+\?/, '?');
  return action.what ? `Shall I ${action.what}?` : null;
}

function holdForYes(rec, action) {
  const call = rec._call;
  if (!call || !rec.device_id || rec.bench) return null;
  const q = readBackQuestion(call.name, call.args, action);
  if (!q || q.length > READ_BACK_MAX) return null;
  // asked: his line that started the job, so a phone job goes on after his yes (router.js routeStream).
  heldActs.set(rec.device_id, { name: call.name, args: call.args, q, at: Date.now(), turn_id: rec.turn_id, asked: rec.after_yes?.asked || rec.text, his: rec.voice_his === true });
  if (rec.turn_id) askedIn.set(rec.turn_id, q);
  log(call.name, 'held for his yes (read-back)');
  return q;
}

/** The read-back question this turn's reply ends with, once; null when none. */
export function readBackAsked(turnId) {
  const q = askedIn.get(turnId) || null;
  if (q) {
    askedIn.delete(turnId);
    // Asked now: his yes counts from this moment. A phone job can finish in the background and its
    // question be spoken minutes later (later-answer.js); until it is spoken the act is not his to answer.
    for (const h of heldActs.values()) if (h.turn_id === turnId) { h.said = true; h.at = Date.now(); }
  }
  return q;
}

/** The act held for this device, if still fresh. */
export function heldAct(device, now = Date.now()) {
  const h = heldActs.get(device);
  if (h && now - h.at > READ_BACK_MS) { heldActs.delete(device); return null; }
  return h || null;
}
export function dropHeld(device) { heldActs.delete(device); }
/** His proven Allow for the held act (act-proof.js, board 1339): it may run on his next yes, for a short while. */
export function markProved(device, now = Date.now()) {
  const h = heldAct(device, now);
  if (!h) return false;
  h.proved = now;
  return true;
}

/** He said yes: the held act runs now, for this turn (rec from memory-tool turnRecord). */
export async function runHeld(device, rec, h = heldAct(device)) {
  heldActs.delete(device);
  const t = h && TOOLS.find((x) => x.name === h.name);
  if (!t) return null;
  rec.readBackYes = true;
  rec._call = { name: h.name, args: h.args };
  try { return await t.run(rec, h.args); } catch (e) { log(h.name, `failed after his yes: ${e.message}`); return fail(`It failed: ${e.message}`); }
}

/** Notes what a tool did, for the turn's reply (the receipt: action-receipt.js, router.js). */
function did(rec, name, what) {
  rec.effects.done.push({ tool: name, what: String(what).slice(0, 120) });
  log(name, 'done');
}

/** The phone tools need his phone on this very turn, before its reply has gone. */
function phoneProblem(rec) {
  if (!String(rec.source || '').startsWith('phone')) return 'This line did not come from his phone, so this cannot be done from here.';
  return null;
}

// A screenshot the hub judged to show money or identity details (device-triggers.js judgeSensitive).
const KEPT_HOME = 'It shows money, account or identity details, so it stays on his hub and is not described here. Tell him to ask about it out loud: ΠAN answers it on the hub.';

/** last_photo's answer for a screenshot he took: the hub's own reading, waited for a little when it
 *  is still being read, and nothing of it when it is sensitive or not read. */
async function screenshotResult(rec, s, trig) {
  const read = await trig.screenshotReady(s, 10_000);
  const base = { source: 'screenshot', from: 'the screenshot he took on his phone', taken: ago(s.at) };
  if (!read) return { ...base, shows: undefined, note: 'It is still being read on his hub. Try again in a few seconds.' };
  if (s.sensitive !== false) return { ...base, shows: undefined, note: KEPT_HOME };
  outsideIn(rec, 'screenshot');   // a screenshot holds other people's words (outside-text.js)
  return { ...base, shows: String(s.description || '').slice(0, 1500) };
}

// ---- phone use (board 1326) ----
// Moving around his phone's apps (open, read, tap a plain button, type, scroll, back) goes ahead on his
// own turn even with the screen's text in front of the model: it changes nothing anyone else sees.
// The other-voice rule and "do what it says" still refuse. A tap that sends, buys, books, pays, posts,
// deletes or changes a setting is never a plain tap: phone_tap refuses it and phone_commit holds it
// for his yes, with ΠAN's own question.

/** Pure-ish: the gate for a phone move: actionGate without the outside-text hold. null = go. */
function moveGate(rec, what) {
  if (!rec) return NO_KEY;
  const g = actionGate({ intent: 'smart_tool', what }, rec.text, gateContext(rec));
  return g ? `${g.response} Not done.` : null;
}

/** A fresh read of the turn's phone, marked as outside text for this turn. */
async function readPhone(rec) {
  const { onPhone, screenForModel } = await import('./phone-use.js');
  const r = await onPhone(rec, 'read_screen');
  if (!r.ok) return { problem: r.error || 'The phone did not answer.' };
  outsideIn(rec, 'screen');   // a screen holds other people's words (outside-text.js)
  rec.outsideFrom = [...new Set([...(rec.outsideFrom || []), 'screen'])];
  rec.phoneApp = r.app || r.package || rec.phoneApp;
  log('phone', `read ${r.device || 'the phone'}: ${r.package || 'unknown app'}, ${(r.elements || []).length} elements`);   // never its words
  return { r, view: screenForModel(r) };
}

const PHONE_SETTLE_MS = 900;
const settle = () => new Promise((res) => setTimeout(res, PHONE_SETTLE_MS));

// ---- the tools ----

async function threadsOf() {
  const tr = await import('./thread-relay.js');
  return { tr, threads: tr.listThreads() };
}

/** Pure: the thread list as the tool returns it. */
export function threadRows(threads, now = Date.now()) {
  return threads.slice(0, 15).map((t) => ({ title: t.title, computer: t.host, relay_on: !!t.host_alive, last_active: ago(t.last_activity, now), ...(t.theirs ? { someone_elses: t.owner_name || true } : {}) }));
}

function findThread(tr, threads, name) {
  const m = tr.matchThread(String(name || ''), threads, { ordered: true });
  if (m.ok) return { thread: m.thread };
  const names = (m.candidates || []).slice(0, 3).map((c) => c.title);
  return { problem: m.reason === 'ambiguous' ? `More than one thread fits: ${names.join('; ')}. Ask him which.` : `No thread is called that.${names.length ? ` Closest: ${names.join('; ')}.` : ''} list_threads shows them all.` };
}

/**
 * A send to a thread the model says changes nothing (board 1361). {} when the usual gate decides (the
 * model says it changes something, or he already said yes to it); else { no, readOnly }: no is the
 * refusal or null, readOnly is true when it goes only because it reads (outside text was in front of
 * the model, which would otherwise hold it for his yes).
 */
export function readOnlySend(rec, changes, act = { intent: 'smart_tool', what: 'pass a question on' }) {
  if (!rec) return { no: NO_KEY, readOnly: false };
  if (String(changes || '').trim().toLowerCase() !== 'no' || rec.readBackYes) return {};
  markWeb(rec);
  const g = actionGate(act, rec.text, gateContext(rec));
  if (g) return { no: `${g.response} Not done.`, readOnly: false };
  if (rec.outside) log('send_to_thread', `outside text in front (${(rec.outsideFrom || []).join(', ') || 'kind not known'}), sent read only without asking`);
  return { no: null, readOnly: !!rec.outside };
}

/** Pure: how the model is told to put a send to him (boards 1254, 1315, 1360). */
export function sendNote(relay, down = false) {
  // Report 186 (Dec 10): "I'm on it" before an answer that said it could not be done, and "it may not
  // get through" for a send that went through. Only what is known: it was passed on, and why it may wait.
  const state = down || relay?.alive ? '' : relay?.guard_alive ? ' The app on that computer is closed, so it may take a minute or two.' : ' That computer looks off or asleep, so it waits until it is back.';
  return `Passed on.${state} Its answer is read to him when it comes. Tell him only that you passed it on, in a few words of your own first person ("I've passed it on"): do not say you are on it, do not promise what will be done, and do not guess whether it gets through or what the answer will be. To him it is all ΠAN, so never say you sent it to a thread or name the thread.`;
}

// His own messages to his Claude Code threads (board 1244, Dec 5): asked about his latest one, the
// smart model answered from his spoken lines, and asked when it was sent, said it could not see one.
// Every Claude session reports each prompt here (UserPromptSubmit), so ΠAN has them with their time.
const CLAUDE_MSG_CHARS = 1500;
/** Pure: the rows as the tool returns them, newest first. rows: { data, created_at } from events. */
export function claudeMessageRows(rows, now = Date.now(), limit = 5) {
  const msgs = [];
  for (const r of rows || []) {
    let d = {};
    try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    const p = String(d.prompt || '');
    // Not his words: a hook's or the app's own (scheduled tasks, commands, reminders).
    if (!p.trim() || /<scheduled-task\b|<command-name>|<local-command|<task-notification|<system-reminder/i.test(p)) continue;
    // Also not his: a helper agent's report, another thread's message (only the voice relay carries
    // his own words), or the summary a thread writes when it runs out of room (Dec 7: a helper's
    // report on Muse came back as "his latest message").
    if (/^\s*<agent-message\b/i.test(p) || /^\s*This session is being continued from a previous conversation/i.test(p)) continue;
    if (/^\s*<cross-session-message\b/i.test(p) && !/^\s*<cross-session-message\b[^>]*from-name="PAN Voice Relay"/i.test(p)) continue;
    const text = p.replace(/<pasted_content\b[\s\S]*?<\/pasted_content>/gi, ' [pasted text] ').replace(/\s+/g, ' ').trim();
    const at = Date.parse(String(r.created_at || '').replace(' ', 'T'));
    const base = String(d.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    msgs.push({
      // The whole date and the zone, so a "when exactly" needs no sums (dev, Dec 6: from "Sunday,
      // 34 days ago" the model worked the date out itself and could not say the zone).
      sent: Number.isFinite(at) ? `${new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })} (${ago(at, now)})` : 'unknown',
      folder: base || undefined,
      text: text.length > CLAUDE_MSG_CHARS ? `${text.slice(0, CLAUDE_MSG_CHARS)}…` : text,
    });
    if (msgs.length >= limit) break;
  }
  return msgs;
}

export const TOOLS = [
  {
    // Dec 7, report 139: asked by a new user what ΠAN is and can do, the smart model
    // had nothing but its own one line ("a memory for your life that you talk to"). The text lives in
    // about-pan.md so it can be rewritten without code.
    name: 'about_pan', read: true,
    about: 'What ΠAN is and what a person can do with it, in ΠAN\'s own words. Use it when anyone asks what ΠAN is, what it can do, or how to start. Tell it with life, as moments from their day, in your own words and sized for speech; never call ΠAN an assistant.',
    args: {},
    async run() {
      const { readFileSync } = await import('node:fs');
      return out(readFileSync(new URL('./about-pan.md', import.meta.url), 'utf8').trim());
    },
  },
  {
    name: 'claude_messages', read: true,
    about: 'His own latest messages to his Claude Code threads, newest first: when he sent each one, the project folder, and the words. Use it when he asks about a message he sent to Claude or to a thread. Say which one you read and when he sent it; if none fits, say so.',
    args: {},
    async run(rec) {
      const { all } = await import('./db.js');
      const rows = all(`SELECT data, created_at FROM events WHERE event_type = 'UserPromptSubmit' ORDER BY id DESC LIMIT 40`);
      const messages = claudeMessageRows(rows);
      return out(messages.length ? { messages } : 'No message to a Claude thread is on record.');
    },
  },
  {
    name: 'list_threads', read: true,
    about: 'His Claude Code threads on his computers that ΠAN can reach: title, computer, whether its relay is on, last active.',
    args: {},
    async run(rec) {
      const { threads } = await threadsOf();
      return out({ threads: threadRows(threads) });
    },
  },
  {
    name: 'thread_last_answer', read: true,
    about: 'The last answer a Claude thread sent back through ΠAN, or where a message to it stands. thread: its name as he says it. Tell him the answer as your own, in the first person: to him it is all ΠAN, so never say a thread said it.',
    args: { thread: 'string' },
    async run(rec, { thread }) {
      const { tr, threads } = await threadsOf();
      const f = findThread(tr, threads, thread);
      if (f.problem) return fail(f.problem);
      let job = tr.listJobs({ limit: 200 }).find((j) => j.session_id === f.thread.session_id);
      // Passed to a stand-in while that computer's account was out of usage (board 1358): its answer.
      const moved = job && tr.movedTo(job);
      if (moved) job = tr.getJob(moved) || job;
      if (!job) return out({ thread: f.thread.title, answer: null, note: 'Nothing was sent to it through ΠAN lately. search_memory has what it did.' });
      const sent = { thread: f.thread.title, status: job.status, asked: ago(job.created_at) };
      if (job.status !== 'replied' && job.status !== 'failed') return out({ ...sent, where: tr.waitingSpeech(job) });
      // Another Claude's words: outside text for this turn (outside-text.js).
      outsideIn(rec, 'his thread');
      return out({ ...sent, answered: ago(job.replied_at), answer: job.status === 'failed' ? `failed: ${job.error || ''}` : String(job.reply || '').slice(0, 3000) });
    },
  },
  {
    name: 'send_to_thread',
    about: 'Send a message to one of his Claude threads through ΠAN\'s thread relay, the way he would by voice. Its answer is read to him on his phone when it comes. thread: its name; text: the whole message for it; changes: "no" when the message only asks it to look, check, find out, explain or report and change nothing, "yes" when it asks it to change, fix, build, send, restart, install or delete anything. Before its answer comes, never promise what will be done and never guess whether it gets through: say only that you passed it on. To him it is all ΠAN: never say you sent it to a thread.',
    args: { thread: 'string', text: 'string', changes: 'string?' },
    async run(rec, { thread, text, changes }) {
      const body = String(text || '').trim();
      if (!body) return fail('No text to send.');
      const { tr, threads } = await threadsOf();
      const f = findThread(tr, threads, thread);
      if (f.problem) return fail(f.problem);
      const name = tr.shortTitle(f.thread.title);
      const act = { intent: 'smart_tool', what: `take on "${body.slice(0, 60)}"` };
      // Board 1361 (the owner, Dec 10): an ask that only reads or reports goes without his yes, even
      // with outside text in front of the model; a yes only where the thread would change something.
      // What guards it is the thread itself: such a send is marked read only (thread-relay.js
      // composeMessage), so the thread is told to look and report and change nothing, whatever the
      // words say. A page cannot make a "no" send change anything. The other checks (whose voice, his
      // line obeying a text) stay.
      const ro = readOnlySend(rec, changes, act);
      const no = ro.no !== undefined ? ro.no : gateFor(rec, act);
      if (no) return fail(no);
      if (rec.bench) { did(rec, 'send_to_thread', `test: ${name}${ro.readOnly ? ', read only' : ''}`); return out(`Test turn: nothing sent to ${name}.`); }
      const { job, plan } = tr.sendOnce({ thread: f.thread, text: body, utterance: rec.text || body, source: rec.source || null, device_id: rec.device_id || null, kind: 'send', convo: null, asked_by: null, read_only: ro.readOnly });
      const relay = tr.relayStatus().find((r) => r.host === job.host);
      did(rec, 'send_to_thread', name);
      return out({ sent_to: job.title || f.thread.title, job: job.id, same_talk: plan === 'new' ? undefined : plan,
        ...(ro.readOnly ? { read_only: true } : {}), note: sendNote(relay, tr.relayDown(relay)) });
    },
  },
  {
    name: 'take_photo',
    about: 'Take a new photo with his phone\'s camera when your reply ends; his phone then answers his line from it and says which camera. Use when he asks you to look, or to look again.',
    args: {},
    async run(rec) {
      const p = phoneProblem(rec);
      if (p) return fail(p);
      if (!rec.canCamera) return fail('His phone\'s camera is off for ΠAN on this device, so no photo can be taken.');
      const no = gateFor(rec, { intent: 'smart_tool', what: 'take a photo with your phone' });
      if (no) return fail(no);
      rec.effects.camera = true;
      did(rec, 'take_photo', 'photo');
      return out('The photo is taken when your reply ends and his phone answers from it. Say nothing else, or a few words at most.');
    },
  },
  {
    name: 'last_photo', read: true,
    about: 'What the last photo ΠAN took showed, the last screenshot he took on his phone, or the last window it read: what it shows, where it came from (source) and how long ago, for a question about it.',
    args: {},
    async run(rec) {
      const [{ lastLook }, { sourceName }, trig] = await Promise.all([import('./conv-state-watcher.js'), import('./looks.js'), import('./device-triggers.js')]);
      const l = lastLook();
      // A screenshot he took after the last look (board 1262): the hub's own reading of it.
      const s = trig.lastScreenshot();
      if (s && (!l || s.at > l.at + 1000)) return out(await screenshotResult(rec, s, trig));
      if (!l) return out({ photo: null, note: 'No photo, screenshot or window read in the last 15 minutes. take_photo takes one.' });
      outsideIn(rec, 'camera');   // a photo can hold a sign's words (outside-text.js)
      // A screenshot judged to show money or identity details stays on the hub: not described here.
      if (l.sensitive) return out({ source: l.source, from: sourceName(l), taken: ago(l.at), shows: undefined, note: KEPT_HOME });
      // The same source rule as every look (looks.js): say where it came from.
      return out({ source: l.source, from: sourceName(l), taken: ago(l.at), question: l.question || undefined, shows: String(l.description || l.said || '').slice(0, 1500), said_then: l.said ? String(l.said).slice(0, 600) : undefined });
    },
  },
  {
    name: 'set_timer',
    about: 'Set a timer on his phone\'s clock app. seconds: its length.',
    args: { seconds: 'number' },
    async run(rec, { seconds }) {
      const secs = Math.round(Number(seconds));
      if (!(secs > 0 && secs <= 24 * 3600)) return fail('The length must be between one second and a day.');
      const p = phoneProblem(rec) || (await oldApp(rec));
      if (p) return fail(p);
      const { sayLength } = await import('./timer-ask.js');
      const no = gateFor(rec, { intent: 'smart_tool', what: `set a timer for ${sayLength(secs)}` });
      if (no) return fail(no);
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'set_timer', args: { seconds: String(secs) } });
      did(rec, 'set_timer', sayLength(secs));
      return out(`Timer for ${sayLength(secs)} goes to his phone with your reply.`);
    },
  },
  {
    name: 'set_alarm',
    about: 'Set an alarm on his phone\'s clock app, in his own time. A reminder at a time is an alarm with the reminder as its label. hour 0-23, minute 0-59.',
    args: { hour: 'number', minute: 'number', label: 'string?' },
    async run(rec, { hour, minute, label }) {
      const h = Math.floor(Number(hour)), m = Math.floor(Number(minute || 0));
      if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) return fail('hour 0-23 and minute 0-59.');
      const p = phoneProblem(rec) || (await oldApp(rec));
      if (p) return fail(p);
      const { sayClock } = await import('./timer-ask.js');
      const at = sayClock({ hour: h, minute: m });
      const no = gateFor(rec, { intent: 'smart_tool', what: `set an alarm for ${at}` });
      if (no) return fail(no);
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'set_alarm', args: { hour: String(h), minute: String(m), label: String(label || 'ΠAN').slice(0, 80) } });
      did(rec, 'set_alarm', at);
      return out(`Alarm for ${at} goes to his phone with your reply.`);
    },
  },
  {
    name: 'save_note',
    about: 'Keep a note in his ΠAN memory, as "make a note that ..." does. text: the note, in his words.',
    args: { text: 'string' },
    async run(rec, { text }) {
      const body = String(text || '').trim();
      if (!body) return fail('No text to keep.');
      const no = gateFor(rec, { intent: 'smart_tool', what: `keep a note: "${body.slice(0, 60)}"` });
      if (no) return fail(no);
      if (rec.forget) return fail("Don't remember is on, so nothing is kept.");
      if (rec.bench) { did(rec, 'save_note', 'test'); return out('Test turn: nothing kept.'); }
      const { noteRow } = await import('./his-reports.js');
      const id = noteRow(body, 'smart_tool');
      if (!id) return fail('The note could not be kept.');
      did(rec, 'save_note', 'note');
      return out('Kept.');
    },
  },
  {
    name: 'save_rule',
    about: 'Keep a rule he gives for later: when something comes up (trigger: the words it is about), answer the way he said (instruction: his rule, in his words). Kept until he drops it.',
    args: { trigger: 'string', instruction: 'string' },
    async run(rec, { trigger, instruction }) {
      const tg = String(trigger || '').trim(), ins = String(instruction || '').trim();
      const { keepRule, contentWords } = await import('./told-rules.js');
      if (!contentWords(tg).length || !ins) return fail('A rule needs a trigger with real words in it and the instruction.');
      const no = gateFor(rec, { intent: 'smart_tool', what: `keep the rule "${ins.slice(0, 60)}"` });
      if (no) return fail(no);
      if (rec.forget) return fail("Don't remember is on, so nothing is kept.");
      keepRule({ trigger: tg.slice(0, 200), text: ins.slice(0, 600) }, rec.bench);
      did(rec, 'save_rule', 'rule');
      return out('Kept. When it comes up, the rule is in front of whoever answers.');
    },
  },
  {
    name: 'list_rules', read: true,
    about: 'The rules he has given ΠAN for later (trigger and instruction), newest last.',
    args: {},
    async run(rec) {
      const { loadRules } = await import('./told-rules.js');
      return out({ rules: loadRules(rec.bench).map((r) => ({ trigger: r.trigger, instruction: r.text, kept: ago(r.at) })) });
    },
  },
  {
    name: 'what_screens_show', read: true,
    about: 'What his computers\' screens show now (not his phone or tablet: phone_read reads those): the window in front on each computer he used in the last two minutes.',
    args: {},
    async run() {
      const { screenTitlesNow } = await import('./router.js');
      const s = screenTitlesNow();
      return out(s.length ? { screens: s.map((x) => ({ computer: x.device, window: x.title })) } : { screens: [], note: 'No computer of his has been used in the last two minutes.' });
    },
  },
  {
    name: 'home_list', read: true,
    about: 'His home\'s lights, plugs and fans in Home Assistant, with their state.',
    args: {},
    async run() {
      try {
        const { listEntities } = await import('./home-assistant.js');
        const all = (await listEntities()).filter((e) => HOME_DOMAINS.has(e.domain));
        return out({ things: all.slice(0, 60).map((e) => ({ name: e.name, kind: e.domain, state: e.state })) });
      } catch (e) { return fail(/not configured/i.test(e.message) ? 'Home Assistant is not set up on his hub.' : `Home Assistant did not answer: ${e.message}`); }
    },
  },
  {
    name: 'home_switch',
    about: 'Switch one of his lights, plugs or fans on or off through Home Assistant. device: its name; action: on, off or toggle.',
    args: { device: 'string', action: 'string' },
    async run(rec, { device, action }) {
      const want = ['on', 'off', 'toggle'].includes(String(action)) ? String(action) : null;
      if (!want) return fail('action must be on, off or toggle.');
      const no = gateFor(rec, { intent: 'home', target: String(device || ''), action: want });
      if (no) return fail(no);
      try {
        const { resolveEntity, controlEntity } = await import('./home-assistant.js');
        const r = await resolveEntity(String(device || ''));
        if (!r.entity) return fail(r.ambiguous ? `More than one fits: ${r.candidates.slice(0, 3).map((c) => c.name).join(', ')}. Ask him which.` : 'Nothing in his home is called that. home_list shows them.');
        if (!HOME_DOMAINS.has(r.entity.domain)) return fail('Only lights, plugs and fans are switched this way.');
        if (rec.bench) { did(rec, 'home_switch', 'test'); return out(`Test turn: ${r.entity.name} not switched.`); }
        const res = await controlEntity(r.entity.entity_id, want);
        if (!res.ok) return fail('It could not be switched.');
        did(rec, 'home_switch', `${res.name} ${want}`);
        return out(`${res.name}: ${want}.`);
      } catch (e) { return fail(/not configured/i.test(e.message) ? 'Home Assistant is not set up on his hub.' : `Home Assistant did not answer: ${e.message}`); }
    },
  },
  // ---- his phone's apps (board 1326) ----
  {
    name: 'phone_read', read: true,
    about: 'Read the screen of the phone or tablet he is talking on (his device, not his computers): which app, its text, and the buttons and fields by their labels. Use it to see where you are before and after a step.',
    args: {},
    async run(rec) {
      const p = await readPhone(rec);
      if (p.problem) return fail(p.problem);
      return out(p.view);
    },
  },
  {
    name: 'phone_open',
    about: 'Open an app on the phone or tablet he is talking on, by the name he uses (Messenger, Maps, Calendar). It only brings the app to the front.',
    args: { app: 'string' },
    async run(rec, { app }) {
      const name = String(app || '').trim();
      if (!name) return fail('Which app?');
      const no = moveGate(rec, `open ${name.slice(0, 40)} on your phone`);
      if (no) return fail(no);
      const { onPhone, phoneOf } = await import('./phone-use.js');
      if (rec.bench) {
        // A test phone with no shell answers as a real one would, so the model's next step is the real one.
        const pp = phoneOf(rec);
        if (pp.problem) return fail(pp.problem);
        did(rec, 'phone_open', 'test'); return out(`Test turn: ${name} not opened.`);
      }
      const r = await onPhone(rec, 'open_app', { app: name });
      if (!r.ok) return fail(r.apps ? `${r.error} Apps on it: ${r.apps.join(', ')}.` : (r.error || 'It did not open.'));
      rec.phoneApp = r.app || name;
      did(rec, 'phone_open', r.app || name);
      const p = await readPhone(rec);
      return out(p.problem ? { opened: r.app || name } : { opened: r.app || name, screen: p.view });
    },
  },
  {
    name: 'phone_tap',
    about: 'Tap a button, a name or a tab on the phone or tablet he is talking on, by its label as phone_read gives it. Only for moving around: a button that sends, buys, books, pays, posts, deletes, allows or changes a setting is refused here; use phone_commit for it. Returns the screen after the tap.',
    args: { label: 'string' },
    async run(rec, { label }) {
      const want = String(label || '').trim();
      if (!want) return fail('Which label?');
      const no = moveGate(rec, `tap "${want.slice(0, 40)}" on your phone`);
      if (no) return fail(no);
      const { findElement, isCommit, onPhone } = await import('./phone-use.js');
      const before = await readPhone(rec);
      if (before.problem) return fail(before.problem);
      const f = findElement(before.r.elements, want);
      if (f.problem) return fail(f.problem);
      // Judged on the element really on the screen, never on the label the model sent.
      if (await isCommit(f.el)) return fail(`"${f.el.text}" sends, buys, confirms or changes something, so it is not a plain tap. Use phone_commit with this label: ΠAN asks him first.`);
      if (rec.bench) { did(rec, 'phone_tap', 'test'); return out(`Test turn: "${f.el.text}" not tapped.`); }
      const r = await onPhone(rec, 'tap', { x: f.el.x, y: f.el.y });
      if (!r.ok) return fail(r.error || 'The tap did not go through.');
      did(rec, 'phone_tap', 'tap');
      await settle();
      const after = await readPhone(rec);
      return out(after.problem ? { tapped: f.el.text } : { tapped: f.el.text, screen: after.view });
    },
  },
  {
    name: 'phone_type',
    about: 'Type text into a field on the phone or tablet he is talking on (field: its label from phone_read; empty for the one in focus). It never sends: sending is phone_commit on the send button, which reads this text back to him first.',
    args: { text: 'string', field: 'string?' },
    async run(rec, { text, field }) {
      const body = String(text || '');
      if (!body.trim()) return fail('No text to type.');
      const no = moveGate(rec, 'type on your phone');
      if (no) return fail(no);
      if (rec.bench) { rec.phoneTyped = body; did(rec, 'phone_type', 'test'); return out('Test turn: nothing typed.'); }
      const { onPhone } = await import('./phone-use.js');
      const r = await onPhone(rec, 'type_text', { text: body, target: String(field || '') });
      if (!r.ok) return fail(r.error || 'It could not type there.');
      rec.phoneTyped = body;
      did(rec, 'phone_type', 'typed');
      return out('Typed. Nothing is sent until phone_commit and his yes.');
    },
  },
  {
    name: 'phone_scroll',
    about: 'Scroll the screen of the phone or tablet he is talking on. direction: down or up. Returns the screen after.',
    args: { direction: 'string' },
    async run(rec, { direction }) {
      const d = String(direction || 'down') === 'up' ? 'up' : 'down';
      const no = moveGate(rec, 'scroll your phone');
      if (no) return fail(no);
      if (rec.bench) { const pp = (await import('./phone-use.js')).phoneOf(rec); return pp.problem ? fail(pp.problem) : out('Test turn: not scrolled.'); }
      const { onPhone } = await import('./phone-use.js');
      const r = await onPhone(rec, 'scroll', { direction: d });
      if (!r.ok) return fail(r.error || 'It did not scroll.');
      await settle();
      const after = await readPhone(rec);
      return out(after.problem ? 'Scrolled.' : { scrolled: d, screen: after.view });
    },
  },
  {
    name: 'phone_back',
    about: 'Press back on the phone or tablet he is talking on. Returns the screen after.',
    args: {},
    async run(rec) {
      const no = moveGate(rec, 'press back on your phone');
      if (no) return fail(no);
      if (rec.bench) { const pp = (await import('./phone-use.js')).phoneOf(rec); return pp.problem ? fail(pp.problem) : out('Test turn: back not pressed.'); }
      const { onPhone } = await import('./phone-use.js');
      const r = await onPhone(rec, 'back');
      if (!r.ok) return fail(r.error || 'Back did not go through.');
      await settle();
      const after = await readPhone(rec);
      return out(after.problem ? 'Pressed back.' : { screen: after.view });
    },
  },
  // ── The phone's own acts, no shell or screen control needed (board 1332, app 0.5.133) ──
  // Sent with the reply as actions the app runs itself, like set_timer.
  {
    name: 'phone_app',
    about: 'Open an app on the phone he is talking on, by the name he uses (Spotify, Maps, Camera). Works without ΠAN\'s shell; use phone_open instead when you then need to read or tap inside the app.',
    args: { app: 'string' },
    async run(rec, { app }) {
      const name = String(app || '').trim();
      if (!name) return fail('Which app?');
      const p = phoneProblem(rec) || (await actsApp(rec));
      if (p) return fail(p);
      // A move, like phone_open: nothing anyone else sees changes, so outside text in front does not hold it.
      const no = moveGate(rec, `open ${name.slice(0, 40)} on your phone`);
      if (no) return fail(no);
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'open_app', args: { app: name.slice(0, 80) } });
      did(rec, 'phone_app', name);
      return out(`${name} opens on his phone with your reply.`);
    },
  },
  {
    name: 'phone_flashlight',
    about: 'Turn the flashlight on the phone he is talking on on or off. on: "on" or "off".',
    args: { on: 'string' },
    async run(rec, { on }) {
      const want = String(on || '').trim().toLowerCase() === 'off' ? 'off' : 'on';
      const p = phoneProblem(rec) || (await actsApp(rec));
      if (p) return fail(p);
      const no = moveGate(rec, `turn your flashlight ${want}`);
      if (no) return fail(no);
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'flashlight', args: { on: want } });
      did(rec, 'phone_flashlight', want);
      return out(`The flashlight goes ${want} with your reply.`);
    },
  },
  {
    name: 'phone_config_page',
    about: 'Open a page of the phone\'s Settings app for him to change something himself: page is one of wifi, bluetooth, display, sound, battery, location, apps, notifications, network, storage, date, language, accessibility, or main. It only opens the page; it changes nothing.',
    args: { page: 'string' },
    async run(rec, { page }) {
      const pages = ['wifi', 'bluetooth', 'display', 'sound', 'battery', 'location', 'apps', 'notifications', 'network', 'storage', 'date', 'language', 'accessibility', 'main'];
      const pg = pages.includes(String(page || '').trim().toLowerCase()) ? String(page).trim().toLowerCase() : 'main';
      const p = phoneProblem(rec) || (await actsApp(rec));
      if (p) return fail(p);
      const no = moveGate(rec, `open your phone's ${pg} settings`);
      if (no) return fail(no);
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'open_settings', args: { page: pg } });
      did(rec, 'phone_config_page', pg);
      return out(`His phone's ${pg === 'main' ? '' : pg + ' '}settings open with your reply.`);
    },
  },
  // ── Show me how (board 1365, show-me-how.js): answer from the guide, point at the place ──
  {
    name: 'guide_read', read: true,
    about: 'The ΠAN guide\'s sections closest to a how-to question about ΠAN itself (how to add a person, change the voice, lock Memory, stop it listening, pair a phone). Answer from these steps, in your own words and sized for speech, one step at a time when they asked to be taught. question: their question in plain English, whatever language they spoke (the guide is in English; answer in theirs). If none fits, say you are not sure rather than guessing at buttons.',
    args: { question: 'string' },
    async run(rec, { question }) {
      const { guideFind } = await import('./show-me-how.js');
      const r = await guideFind(String(question || rec?.text || '').slice(0, 300), { top: 3 });
      if (!r.sections.length) return out({ note: 'The guide could not be searched just now.', pages: r.pages });
      did(rec, 'guide_read', r.sections.map((s) => s.page).join(', '));
      return out({ sections: r.sections.map(({ title, text, score }) => ({ title, text, score })) });
    },
  },
  {
    name: 'phone_show',
    about: 'Show the person where something is in ΠAN on the phone they are talking on: ΠAN opens at that place and rings the button for a few seconds. It only points; it taps and changes nothing, so it is fine on anyone\'s phone. spot is one of: ' + Object.entries(SHOW_SPOTS).map(([k, v]) => `${k} (${v})`).join('; ') + '. Use it with guide_read when someone asks how to do something in ΠAN. For a page of Android\'s own Settings app use phone_config_page.',
    args: { spot: 'string' },
    async run(rec, { spot }) {
      const { SPOTS, SHOW_MIN_CODE, SHOW_MIN_NAME } = await import('./show-me-how.js');
      const id = String(spot || '').trim().toLowerCase();
      if (!SPOTS[id]) return fail(`No such spot. Pick one of: ${Object.keys(SPOTS).join(', ')}.`);
      const p = phoneProblem(rec);
      if (p) return fail(p);
      if (!rec.bench) {
        const { appBuildOn } = await import('./navigate-ask.js');
        const build = appBuildOn(rec.device_id);
        if (build && build.code < SHOW_MIN_CODE) return fail(`This phone's ΠAN app (${build.name || 'an older build'}) needs ${SHOW_MIN_NAME} to point. Tell them where it is in words.`);
      }
      rec.effects.actions.push({ target: 'device', device_type: 'phone', type: 'show_screen', args: { spot: id } });
      did(rec, 'phone_show', id);
      return out(`ΠAN opens at ${SPOTS[id]} on their phone with your reply, ringed for a few seconds. Say where it is too, briefly.`);
    },
  },
  // ── His computers, through a shell (board 1333 step 4, computer-use.js) ──
  {
    name: 'computer_list', read: true,
    about: 'His computers that are on and take commands now: name, which shell a command runs in (Windows cmd or Linux bash), and here: true for the computer he is talking on. When he names no computer and one is here, leave computer empty: the tools use that one.',
    args: {},
    async run(rec) {
      const { computersNow } = await import('./computer-use.js');
      const list = await computersNow();
      const hereId = String(rec?.device_id || '').toLowerCase();
      return out(list.length ? { computers: list.map((c) => ({ name: c.name, shell: c.system, ...(hereId && String(c.id).toLowerCase() === hereId ? { here: true } : {}) })) } : { computers: [], note: 'No computer of his is on and taking commands now.' });
    },
  },
  {
    name: 'computer_run',
    about: 'Run one shell command on one of his computers (computer: its name from computer_list) and get what it printed. Windows runs it in cmd (use powershell -NoProfile -Command "..." for PowerShell), Linux in bash. changes: "no" only for a command that just reads or lists (status, files, disk, processes, logs); "yes" for anything that writes, installs, moves, deletes, sends, starts or stops something. A "yes" command is never run at once: right after your reply ΠAN itself asks him, reading the command, and runs it only on his yes. Say only, in a few words, that you need his yes. Never use it for a password, a key or anything secret.',
    args: { computer: 'string', command: 'string', changes: 'string' },
    async run(rec, args) {
      const cmd = String(args.command || '').trim();
      if (!cmd) return fail('No command.');
      // The money lock (money-lock.js, board 1389): no command that reaches a money website.
      { const { moneySiteIn, lockedWords } = await import('./money-lock.js'); const m = moneySiteIn(cmd); if (m) return fail(`${lockedWords(m)} Not run. Say so plainly.`); }
      if (cmd.length > 2000) return fail('That command is too long to check; split it.');
      const cu = await import('./computer-use.js');
      const p = cu.pickComputer(await cu.computersNow(), args.computer, rec.device_id);
      if (p.problem) return fail(p.problem);
      const name = p.computer.name;
      rec._call = { name: 'computer_run', args: { computer: name, command: cmd, changes: String(args.changes || 'yes') } };
      // The owner, Dec 9 (board 1339): plain reads need no yes at all. A command the model calls a read
      // runs with no question, even with outside text in front, only when its meaning is clearly a read
      // too (risk-ask.js, stricter bar for commands); else it counts as a change and is held.
      const saysRead = String(args.changes || '').trim().toLowerCase() === 'no';
      const isRead = saysRead && !(await riskyAct({ name: 'computer_run', args: rec._call.args, q: readBackQuestion('computer_run', rec._call.args) }));
      if (saysRead && !isRead) { rec._call.args.changes = 'yes'; log('computer_run', 'called a read, but by meaning not clearly one: held like a change'); }
      const act = { intent: 'smart_tool', what: `run "${cmd.slice(0, 50)}" on ${name}` };
      // A clear read skips only the outside-text hold; the other checks (whose voice, his own words) stay.
      const no = isRead ? (actionGate(act, rec.text, gateContext(rec)) ? `${actionGate(act, rec.text, gateContext(rec)).response} Not done.` : null) : gateFor(rec, act);
      if (no) return fail(no);
      // Anything but a clear read counts as changing something: an unsure model asks.
      const changes = !isRead;
      if (changes && !rec.readBackYes) {
        if (rec.bench) { did(rec, 'computer_run', 'test: would ask'); return out(`Test turn: would ask him "${readBackQuestion('computer_run', rec._call.args)}" and wait.`); }
        const asked = holdForYes(rec, { intent: 'smart_tool', what: `run that on ${name}` });
        if (!asked) return fail('Not done: this command is too long to ask about out loud, so he runs it himself.');
        return out(`Not done yet: it needs his yes. Right after your reply ΠAN itself asks him: "${asked}" and runs it if he says yes. Say only, in a few words, that you need his yes. Do not word the question yourself and do not run it.`);
      }
      if (rec.bench) { did(rec, 'computer_run', 'test'); return out(`Test turn: nothing run on ${name}.`); }
      const res = await cu.runOn(p.computer, cmd);
      // What a command printed is outside text for this turn (outside-text.js): nothing it says acts.
      outsideIn(rec, 'computer');
      rec.outsideFrom = [...(rec.outsideFrom || []), 'computer'];
      did(rec, 'computer_run', `${name}: ${cmd}`.slice(0, 120));
      return out({ computer: name, ...res });
    },
  },
  {
    name: 'computer_open',
    about: 'Open a program or a web page on one of his computers (computer: its name from computer_list; target: a program name such as notepad, or a full https:// address).',
    args: { computer: 'string', target: 'string' },
    async run(rec, args) {
      const target = String(args.target || '').trim();
      if (!target) return fail('Open what?');
      // The money lock (money-lock.js, board 1389): never a money website.
      { const { moneySiteIn, lockedWords } = await import('./money-lock.js'); const m = moneySiteIn(target); if (m) return fail(`${lockedWords(m)} Not opened. Say so plainly.`); }
      const cu = await import('./computer-use.js');
      const p = cu.pickComputer(await cu.computersNow(), args.computer, rec.device_id);
      if (p.problem) return fail(p.problem);
      // A move, like opening an app on his phone (phone_app, moveGate): outside text in front does not hold it (Dec 8).
      const no = moveGate(rec, `open ${target.slice(0, 60)} on ${p.computer.name}`);
      if (no) return fail(no);
      if (rec.bench) { did(rec, 'computer_open', 'test'); return out(`Test turn: nothing opened on ${p.computer.name}.`); }
      const r = await cu.openOn(p.computer, target);
      did(rec, 'computer_open', `${p.computer.name}: ${target}`.slice(0, 120));
      return out({ computer: p.computer.name, ...r });
    },
  },
  {
    name: 'computer_show',
    about: 'Show a file from one of his computers on the phone he is talking on: a picture is shown under your reply, any other file as a card he can open (up to 8 MB). computer: its name from computer_list; path: the file\'s full path there (find it first with computer_run if you are not sure). Never say it is shown before this tool says it was sent.',
    args: { computer: 'string', path: 'string' },
    async run(rec, args) {
      const path = String(args.path || '').trim();
      if (!path) return fail('Which file?');
      const p0 = phoneProblem(rec);
      if (p0) return fail(p0);
      const cu = await import('./computer-use.js');
      if (!rec.bench) {
        const { appBuildOn } = await import('./navigate-ask.js');
        const build = appBuildOn(rec.device_id);
        if (build && build.code < cu.SHOW_MIN_APP) return fail(`His phone's ΠAN app (${build.name || 'an older build'}) cannot show a computer's file yet; it needs the next update. Say so plainly.`);
      }
      const p = cu.pickComputer(await cu.computersNow(), args.computer, rec.device_id);
      if (p.problem) return fail(p.problem);
      const no = gateFor(rec, { intent: 'smart_tool', what: `show ${cu.baseName(path)} from ${p.computer.name} on your phone` });
      if (no) return fail(no);
      if (rec.bench) { did(rec, 'computer_show', 'test'); return out(`Test turn: nothing fetched from ${p.computer.name}.`); }
      const f = await cu.fetchFile(p.computer, path);
      if (f.problem) return fail(f.problem);
      const id = cu.keepShown(f.bytes, f.name);
      const { addNote } = await import('./phone-notes.js');
      addNote({ type: 'show', title: 'ΠAN', body: f.name, data: { path: `/api/v1/shown/${id}`, name: f.name, mime: f.mime, turn: rec.turn_id || null } },
        { toDevice: rec.device_id || null, keepMs: 10 * 60_000 });
      did(rec, 'computer_show', `${p.computer.name}: ${f.name}`.slice(0, 120));
      return out({ sent: f.name, from: p.computer.name, kind: f.mime.startsWith('image/') ? 'picture' : 'file', size_kb: Math.round(f.bytes.length / 1024),
        note: 'It is on its way to his phone and shows under your reply in a moment.' });
    },
  },
  {
    name: 'phone_commit',
    about: 'Tap a button on the phone or tablet he is talking on that sends, buys, books, pays, posts, deletes, allows or changes a setting (label as phone_read gives it). It is never done at once: right after your reply ΠAN itself asks him exactly what it will do, and it is done only on his yes. Say only, in a few words, that you need his yes; never word the question yourself.',
    args: { label: 'string' },
    async run(rec, args) {
      const want = String(args.label || '').trim();
      if (!want) return fail('Which button?');
      const no = moveGate(rec, `tap "${want.slice(0, 40)}" on your phone`);
      if (no) return fail(no);
      const { findElement, commitQuestion, onPhone } = await import('./phone-use.js');
      const now = await readPhone(rec);
      if (now.problem) return fail(now.problem);
      const f = findElement(now.r.elements, want);
      if (f.problem) return fail(f.problem);
      const app = now.r.app || now.r.package || '';
      if (rec.readBackYes) {
        // His yes: the same button in the same app, or nothing.
        if (args.app && app && args.app !== app) return fail(`Not done: his phone is in ${app} now, not ${args.app}.`);
        const r = await onPhone(rec, 'tap', { x: f.el.x, y: f.el.y });
        if (!r.ok) return fail(r.error || 'The tap did not go through.');
        did(rec, 'phone_commit', `${f.el.text} in ${app}`.slice(0, 120));
        await settle();
        const after = await readPhone(rec);
        return out(after.problem ? { done: f.el.text } : { done: f.el.text, screen: after.view });
      }
      const q = commitQuestion({ label: f.el.text, app, typed: rec.phoneTyped });
      if (rec.bench) { did(rec, 'phone_commit', 'test'); return out(`Test turn: would ask him "${q}" and wait.`); }
      // Held with the app it was asked in, so a yes after the screen moved on does nothing.
      rec._call = { name: 'phone_commit', args: { label: f.el.text, app } };
      const asked = holdForYes(rec, { intent: 'smart_tool', what: `tap ${f.el.text}`, question: q });
      if (!asked) return fail('Not done: this cannot be asked out loud from here, so he does it himself on the phone.');
      return out(`Not done yet: it needs his yes. Right after your reply ΠAN itself asks him: "${asked}" and does it if he says yes. Say only, in a few words, that you need his yes. Do not word the question yourself and do not do it.`);
    },
  },
];
// Locks, doors, covers, alarms and climate stay out: those are not an everyday switch by voice.
const HOME_DOMAINS = new Set(['light', 'switch', 'fan']);

/** An app too old for the phone's own acts (open_app, flashlight, open_settings: 0.5.133), or null. */
export const PHONE_ACTS_MIN = 262;
async function actsApp(rec) {
  if (rec.bench) return null;
  const { appBuildOn } = await import('./navigate-ask.js');
  const build = appBuildOn(rec.device_id);
  return build && build.code < PHONE_ACTS_MIN ? `His phone's ΠAN app (${build.name || 'an older build'}) needs the next update for this. Say so plainly.` : null;
}

/** An app too old for timers and alarms (timer-ask.js), or null. */
async function oldApp(rec) {
  if (rec.bench) return null;
  const [{ appBuildOn }, { TIMER_MIN_CODE, TIMER_MIN_NAME }] = await Promise.all([import('./navigate-ask.js'), import('./timer-ask.js')]);
  const build = appBuildOn(rec.device_id);
  return build && build.code < TIMER_MIN_CODE ? `His phone's ΠAN app (${build.name || 'an older build'}) needs ${TIMER_MIN_NAME} for this.` : null;
}

/** Runs one tool for a key. */
export async function runTool(name, args = {}) {
  const t = TOOLS.find((x) => x.name === name);
  const rec = turnOfKey(args.key);
  if (!t || !rec) return fail(NO_KEY);
  // A key acts only for its own turn: once that turn's reply has gone, the kept program could still
  // hold the key while someone else talks, so nothing more is done with it (reads stay, like search).
  if (!t.read && rec.closed) return fail('That line is over; this key no longer acts. Use the key of the line you are answering now.');
  try {
    const { key, ...rest } = args;
    rec._call = { name, args: rest };
    log(name, 'called');   // which tool, never its words
    return await t.run(rec, args);
  } catch (e) {
    log(name, `failed: ${e.message}`);
    return fail(`It failed: ${e.message}`);
  }
}

/** Puts every tool on an MCP server (routes/mcp-pan.js /mcp/pan/smart). z: zod. */
export function registerSmartTools(server, z) {
  for (const t of TOOLS) {
    const shape = { key: z.string() };
    for (const [k, ty] of Object.entries(t.args)) {
      const base = ty.startsWith('number') ? z.number() : z.string();
      shape[k] = ty.endsWith('?') ? base.optional() : base;
    }
    server.tool(t.name, `${t.about} Needs the key from the message.`, shape, (args) => runTool(t.name, args));
  }
}

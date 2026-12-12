#!/usr/bin/env node
// PAN thread relay — machine side. Lets PAN voice talk to any Claude Code
// desktop thread on this machine. Hub side: service/src/thread-relay.js.
//
// The Claude desktop app has no external API, so delivery is done by one
// resident desktop thread (the "relay thread") that owns the session-messaging
// tool. Everything that does not need that tool happens here, in plain Node,
// so the relay thread only wakes up when there is something to deliver:
//
//   node relay.js wait     Reports this machine's threads, long-polls the hub,
//                          and posts thread answers back by reading transcripts.
//                          Prints ONE line and exits when a job arrives:
//                            JOB {"job_id","session_id","title","message"}
//                          The relay thread delivers it, acks, and runs wait again.
//   node relay.js guard    ΠAN's always on part (guard-plan.js): while the wait loop is gone it
//                          starts the Claude app again and sends held messages in the background.
//   node relay.js ack <job_id> <delivered|queued> [message_id]
//   node relay.js fail <job_id> <reason...>
//   node relay.js status   ALIVE / DEAD from the hub's heartbeat (exit 0 / 1)
//   node relay.js threads  what this machine would report
//   node relay.js scan <job_id>   debug: what reply the transcript gives for a job
//   node relay.js peek <session_id>   what a status ask would say about a thread
//
// Status jobs ("what is the X thread doing") never reach the relay thread:
// wait answers them from the transcript and keeps polling.
//
// Config: ../pan-client-config.json (hub_ws, device_id) or env PAN_HUB_URL,
// PAN_RELAY_HOST. Optional config key relay_hub_url overrides the hub URL.

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, openSync, readSync, closeSync, mkdirSync, utimesSync } from 'fs';
import { spawn, execFile } from 'child_process';
import { guardPlan, openInApp, appRunning, sendPlan, headlessArgs, liveSession } from './guard-plan.js';
import { connect } from 'net';
import { join, dirname } from 'path';
import { homedir, platform } from 'os';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.PAN_RELAY_STATE || join(__dirname, '.state');   // a test guard uses its own
const LOCK = join(STATE_DIR, 'wait.lock');
const OFFSETS = join(STATE_DIR, 'offsets.json');
const RELAY_TITLE_RE = /(?:^|\s)(?:PAN|ΠΑΝ) Voice Relay\b/i;   // the relay thread itself, also "Mint ΠΑΝ Voice Relay"

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(join(__dirname, '..', 'pan-client-config.json'), 'utf8')); } catch {}
  let hub = process.env.PAN_HUB_URL || cfg.relay_hub_url || '';
  if (!hub && cfg.hub_ws) hub = cfg.hub_ws.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/ws.*$/, '');
  if (!hub) hub = 'http://127.0.0.1:7777';
  const host = process.env.PAN_RELAY_HOST || cfg.device_id || cfg.name || 'local';
  return { hub: hub.replace(/\/$/, ''), host };
}
const { hub: HUB, host: HOST } = loadConfig();
const WAITING_MIRROR = (() => { try { return JSON.parse(readFileSync(join(__dirname, '..', 'pan-client-config.json'), 'utf8')).waiting_mirror || ''; } catch { return ''; } })();

async function api(method, path, body, timeoutMs = 15_000) {
  const r = await fetch(HUB + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Device-Name': `${HOST}-thread-relay` },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${j.error || ''}`);
  return j;
}

// ── Desktop app session metadata ─────────────────────────────────────────────

function sessionRoots() {
  const roots = [];
  if (process.env.CLAUDE_SESSIONS_DIR) roots.push(process.env.CLAUDE_SESSIONS_DIR);
  if (platform() === 'win32') roots.push(join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions'));
  else if (platform() === 'darwin') roots.push(join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions'));
  else roots.push(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Claude', 'claude-code-sessions'));
  return roots.filter(existsSync);
}

// local_<id>.json files live two levels down: <account>/<org>/local_*.json
// Only the signed-in account's threads can be messaged, and that is the account with the newest
// session: the app keeps the folders of accounts it used before, and the Mint changed account.
function sessionFiles() {
  let out = [], newest = -1;
  for (const root of sessionRoots()) {
    for (const a of safeDir(root)) {
      const ap = join(root, a);
      for (const b of safeDir(ap)) {
        const bp = join(ap, b);
        const files = safeDir(bp).filter(f => /^local_.*\.json$/.test(f)).map(f => join(bp, f));
        const at = Math.max(-1, ...files.map(f => { try { return statSync(f).mtimeMs; } catch { return -1; } }));
        if (at > newest) { newest = at; out = files; }
      }
    }
  }
  return out;
}
function safeDir(p) { try { return statSync(p).isDirectory() ? readdirSync(p) : []; } catch { return []; } }

function readMeta(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

let _metaIndex = null, _metaIndexAt = 0;
function metaIndex() {
  if (_metaIndex && Date.now() - _metaIndexAt < 30_000) return _metaIndex;
  _metaIndex = new Map();
  for (const f of sessionFiles()) {
    const id = f.match(/(local_[^\\/]+)\.json$/)[1];
    _metaIndex.set(id, f);
  }
  _metaIndexAt = Date.now();
  return _metaIndex;
}

function listThreads() {
  const cutoff = Date.now() - 60 * 24 * 3600_000;
  const threads = [];
  for (const f of metaIndex().values()) {
    const m = readMeta(f);
    // A scheduled task's run (a keeper, Overnight) is a new session each time: never offered to the
    // hub, so voice can never match one and the list does not fill with them (board 1387, Dec 11).
    if (!m || m.isArchived || !m.title || m.scheduledTaskId || RELAY_TITLE_RE.test(m.title)) continue;
    if ((m.lastActivityAt || 0) < cutoff) continue;
    threads.push({ session_id: m.sessionId, title: m.title, cwd: m.cwd || null, last_activity: m.lastActivityAt || null, pinned: !!m.isStarred });
  }
  return threads.sort((a, b) => (b.last_activity || 0) - (a.last_activity || 0));
}

// ── Session sockets (board 1357, Dec 10) ─────────────────────────────────────
// Every running Claude session (desktop app or terminal) listens on its own socket for messages
// from other sessions, and starts a turn when one comes in while it is idle. The guard writes the
// voice message there itself, so no relay thread is needed. See liveSession in guard-plan.js.

function sessionRegistry() {
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const m = /^(\d+)\.json$/.exec(n);
    if (!m) continue;
    const e = readMeta(join(dir, n));
    if (!e?.messagingSocketPath) continue;
    const key = names.find(k => k.startsWith(`${m[1]}.`) && k.endsWith('.key'));
    const tok = key ? readMeta(join(dir, key))?.peerToken : null;
    if (tok) out.push({ ...e, pid: Number(m[1]), peerToken: tok });
  }
  return out;
}

function sendToSession(entry, text) {
  return new Promise((resolve, reject) => {
    const s = connect(entry.messagingSocketPath);
    const timer = setTimeout(() => { s.destroy(); reject(new Error('the session socket did not answer')); }, 10_000);
    s.on('error', (e) => { clearTimeout(timer); reject(e); });
    s.on('connect', () => {
      s.end(JSON.stringify({ type: 'auth', token: entry.peerToken }) + '\n'
        + JSON.stringify({ type: 'user', message: { role: 'user', content: String(text) } }) + '\n');
    });
    s.on('close', () => { clearTimeout(timer); resolve(); });
  });
}

// ── Transcripts ──────────────────────────────────────────────────────────────

function projectsDir() { return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'); }

function transcriptFor(sessionId) {
  const f = metaIndex().get(sessionId) || (_metaIndexAt = 0, metaIndex().get(sessionId));
  const m = f && readMeta(f);
  if (!m || !m.cliSessionId) return null;
  const name = `${m.cliSessionId}.jsonl`;
  const guess = join(projectsDir(), String(m.cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), name);
  if (existsSync(guess)) return guess;
  for (const d of safeDir(projectsDir())) {
    const p = join(projectsDir(), d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

function readFrom(file, offset) {
  const size = statSync(file).size;
  const start = Math.max(0, Math.min(offset, size));
  const len = size - start;
  const buf = Buffer.alloc(len);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, len, start); } finally { closeSync(fd); }
  return { text: buf.toString('utf8'), start, size };
}

function loadOffsets() { try { return JSON.parse(readFileSync(OFFSETS, 'utf8')); } catch { return {}; } }
function saveOffsets(o) { try { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(OFFSETS, JSON.stringify(o)); } catch {} }

function contentText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter(b => b && b.type === 'text').map(b => b.text).join('\n');
  return '';
}
function isToolResult(o) {
  const c = o.message?.content;
  return Array.isArray(c) && c.some(b => b && b.type === 'tool_result');
}

// Find the turn our message started and, once it has ended, the thread's
// final answer. Returns { state: 'not_yet'|'running'|'done', reply }.
function scanForReply(job) {
  const file = transcriptFor(job.session_id);
  if (!file) return { state: 'no_transcript' };
  const offsets = loadOffsets();
  const known = offsets[job.id];
  const marker = `req ${job.id}`;
  const size = statSync(file).size;

  let from = known && known.file === file ? known.offset : Math.max(0, size - 8 * 1024 * 1024);
  let { text, start } = readFrom(file, from);
  let idx = text.indexOf(marker);
  if (idx < 0 && !known && start > 0) {
    ({ text, start } = readFrom(file, Math.max(0, size - 64 * 1024 * 1024)));
    idx = text.indexOf(marker);
  }
  if (idx < 0) return { state: 'not_yet' };

  const lineStart = text.lastIndexOf('\n', idx) + 1;
  if (!known) {
    offsets[job.id] = { file, offset: start + Buffer.byteLength(text.slice(0, lineStart), 'utf8') };
    saveOffsets(offsets);
  }

  const lines = text.slice(lineStart).split('\n');
  let sawMarker = false, ended = false;
  const assistants = [];
  let lastLine = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!sawMarker) {
      if (o.type === 'user' && contentText(o.message?.content).includes(marker)) sawMarker = true;
      // A message put in through the session's socket while it was busy is written as a queued command.
      if (o.type === 'attachment' && String(o.attachment?.prompt || '').includes(marker)) sawMarker = true;
      continue;
    }
    if (o.type === 'assistant') { assistants.push(o); lastLine = o; continue; }
    if (o.type === 'system' && (o.subtype === 'stop_hook_summary' || o.subtype === 'turn_duration')) { ended = true; break; }
    if (o.type === 'user' && !isToolResult(o) && !o.isMeta) {
      const t = contentText(o.message?.content);
      if (t && !t.startsWith('<')) { ended = true; break; }
      if (/\[Request interrupted/.test(t)) { ended = true; break; }
    }
  }
  if (!sawMarker) return { state: 'not_yet' };
  if (!ended && lastLine && lastLine.message?.stop_reason === 'end_turn') {
    // No stop hook on this machine: treat a quiet file after end_turn as done.
    if (Date.now() - statSync(file).mtimeMs > 20_000) ended = true;
  }
  if (!ended) return { state: 'running' };

  // The answer is what was said after the last tool call.
  let lastTool = -1;
  assistants.forEach((o, i) => { const c = o.message?.content; if (Array.isArray(c) && c.some(b => b.type === 'tool_use')) lastTool = i; });
  let reply = assistants.slice(lastTool + 1).map(o => contentText(o.message?.content)).filter(Boolean).join('\n\n').trim();
  if (!reply) reply = assistants.map(o => contentText(o.message?.content)).filter(Boolean).join('\n\n').trim();
  return { state: 'done', reply: reply || '(The thread finished without a text answer.)' };
}

// "What is the X thread doing?" answered from the transcript tail, so the
// thread itself is never messaged or interrupted.
// Spoken aloud, so no paths or raw commands.
function describeTool(b) {
  const i = b.input || {};
  const file = i.file_path ? String(i.file_path).split(/[\\/]/).pop() : '';
  const verbs = { Edit: 'editing', Write: 'writing', Read: 'reading', NotebookEdit: 'editing' };
  if (verbs[b.name] && file) return `${verbs[b.name]} ${file}`;
  if (i.description) return String(i.description).split('\n')[0].slice(0, 100);
  if (b.name === 'Bash' || b.name === 'PowerShell') return 'running a command';
  if (/^(?:Grep|Glob)$/.test(b.name)) return 'searching the code';
  return b.name.replace(/^mcp__[^_]+__/, '').replace(/_/g, ' ');
}
function threadStatus(sessionId) {
  const file = transcriptFor(sessionId);
  if (!file) return "I couldn't find its transcript.";
  const { text } = readFrom(file, Math.max(0, statSync(file).size - 2 * 1024 * 1024));
  let working = false, lastSaid = '', lastTool = null, lastAsk = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'assistant') {
      working = true;
      const c = o.message?.content;
      const said = contentText(c).trim();
      if (said) lastSaid = said;
      const tool = Array.isArray(c) ? c.filter(b => b.type === 'tool_use').pop() : null;
      if (tool) lastTool = tool;
    } else if (o.type === 'system' && (o.subtype === 'stop_hook_summary' || o.subtype === 'turn_duration')) {
      working = false; lastTool = null;
    } else if (o.type === 'user' && !isToolResult(o) && !o.isMeta) {
      const t = contentText(o.message?.content).trim();
      if (t && !t.startsWith('<')) { working = true; lastAsk = t; lastTool = null; }
    }
  }
  const ageMin = Math.round((Date.now() - statSync(file).mtimeMs) / 60_000);
  // A turn with no activity for 10 minutes is not really running (app closed, waiting on a prompt).
  if (working && ageMin >= 10) working = false;
  const when = ageMin < 1 ? 'just now' : ageMin < 90 ? `${ageMin} minutes ago` : `${Math.round(ageMin / 60)} hours ago`;
  const short = s => s.replace(/\s+/g, ' ').slice(0, 300);
  if (working) {
    return `It's working right now${lastTool ? `: ${describeTool(lastTool)}` : ''}.`
      + (lastSaid ? ` Last it said: ${short(lastSaid)}` : lastAsk ? ` It was asked: ${short(lastAsk)}` : '');
  }
  return `It's idle, last active ${when}.` + (lastSaid ? ` Last it said: ${short(lastSaid)}` : '');
}

// ── Threads waiting on the owner (2026-11-13) ──────────────────────────────────────
// The Status mod's "needs you" only knew WoE ATC rows, so a thread that simply ended its turn asking him something
// ("Tell me which ones pass") never showed. Every report cycle this writes .state/waiting.json: idle threads whose
// last reply asks him something, or that wait on a permission prompt. A mod cannot read multi GB transcripts; this can,
// from the tail, once per turn.
const WAITING = join(STATE_DIR, 'waiting.json');
const ASK_RE = /\?|\b(tell me|let me know|want me to|should i|do you want|which (one|ones)|your call|ok them|approve|pick one|choose|confirm|say the word|say go|waiting (on|for) you)\b/i;
const _waitCache = new Map();
function lastReply(file) {
  const { text } = readFrom(file, Math.max(0, statSync(file).size - 512 * 1024));
  let said = '', ended = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'assistant') {
      const t = contentText(o.message?.content).trim();
      if (t) said = t;
      ended = false;
    } else if (o.type === 'system' && (o.subtype === 'stop_hook_summary' || o.subtype === 'turn_duration')) {
      ended = true;
    } else if (o.type === 'user' && !isToolResult(o) && !o.isMeta) {
      const t = contentText(o.message?.content).trim();
      if (t && !t.startsWith('<')) { said = ''; ended = false; }
    }
  }
  return { said, ended };
}
function waitingThreads() {
  const now = Date.now(), out = [];
  for (const f of metaIndex().values()) {
    const m = readMeta(f);
    if (!m || m.isArchived || !m.title || m.scheduledTaskId || RELAY_TITLE_RE.test(m.title)) continue;
    const act = Number(m.lastActivityAt) || 0, edge = Number(m.lastTurnEdgeAt) || 0, user = Number(m.latestUserFrameAt) || 0;
    if (now - act > 3 * 24 * 3600_000) continue;
    if (m.interruptedAwaitingPerson) { out.push({ session_id: m.sessionId, title: m.title, since: act, ask: 'waiting on a permission prompt' }); continue; }
    const working = now - act < 2 * 3600_000 && edge > 0 && (user === edge || act - edge > 5000);
    if (working) continue;
    let hit = _waitCache.get(m.sessionId);
    if (!hit || hit.act !== act) {
      const file = transcriptFor(m.sessionId);
      let r = { said: '', ended: false };
      try { if (file) r = lastReply(file); } catch {}
      const tail = r.said.slice(-250); // only the closing lines: a "?" quoted further up is not a question to him
      hit = { act, ask: r.ended && ASK_RE.test(tail) ? tail.replace(/\s+/g, ' ').trim().slice(-200) : '' };
      _waitCache.set(m.sessionId, hit);
    }
    if (hit.ask) out.push({ session_id: m.sessionId, title: m.title, since: act, ask: hit.ask });
  }
  return out.sort((a, b) => b.since - a.since);
}
function writeWaiting() {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const body = JSON.stringify({ host: HOST, at: Date.now(), threads: waitingThreads() });
    writeFileSync(WAITING, body);
    // Optional copy into a folder a local web server already serves, so the other PC can read it
    // (config key waiting_mirror, a file path; kept in the local config so no personal path is in the code).
    if (WAITING_MIRROR) { try { mkdirSync(dirname(WAITING_MIRROR), { recursive: true }); writeFileSync(WAITING_MIRROR, body); } catch {} }
  } catch (e) { log(`waiting scan failed: ${e.message}`); }
}

async function checkReplies() {
  let jobs = [];
  try { jobs = (await api('GET', `/api/v1/threads/jobs?host=${encodeURIComponent(HOST)}&status=delivered`))?.jobs || []; } catch { return; }
  for (const job of jobs) {
    try {
      const r = scanForReply(job);
      if (r.state === 'done') {
        await api('POST', `/api/v1/threads/jobs/${job.id}/reply`, { text: r.reply });
        const o = loadOffsets(); delete o[job.id]; saveOffsets(o);
        log(`reply posted for ${job.id} (${job.title}): ${r.reply.slice(0, 80)}`);
      } else if (r.state === 'no_transcript' && Date.now() - job.delivered_at > 5 * 60_000) {
        await api('POST', `/api/v1/threads/jobs/${job.id}/fail`, { error: 'its transcript could not be found' });
      }
    } catch (e) { log(`reply check ${job.id}: ${e.message}`); }
  }
}

// ── wait loop ────────────────────────────────────────────────────────────────

function log(msg) { process.stderr.write(`[relay ${new Date().toISOString().slice(11, 19)}] ${msg}\n`); }

function takeLock() {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(LOCK, String(process.pid));
}
function ownsLock() { try { return readFileSync(LOCK, 'utf8').trim() === String(process.pid); } catch { return false; } }

// Exiting while a fetch socket is still closing trips a libuv assertion on
// Windows ("UV_HANDLE_CLOSING", exit 127). Let the reply check in flight
// finish, flush stdout, then exit, so the JOB line can never be lost.
let replyRun = null;
function startReplyCheck() {
  if (!replyRun) replyRun = checkReplies().catch(() => {}).finally(() => { replyRun = null; });
}
async function finish(replyTimer, line) {
  clearInterval(replyTimer);
  if (replyRun) await replyRun;
  await new Promise(r => process.stdout.write(line + '\n', r));
  setTimeout(() => process.exit(0), 200);
  await new Promise(() => {});
}

async function waitLoop() {
  takeLock();
  let lastReport = 0;
  const replyTimer = setInterval(startReplyCheck, 3000);
  startReplyCheck();
  for (;;) {
    if (!ownsLock()) await finish(replyTimer, 'SUPERSEDED another wait loop took over; nothing to do');
    try { const t = new Date(); utimesSync(LOCK, t, t); } catch {}   // the guard reads this as "the loop is here"
    if (Date.now() - lastReport > 60_000) {
      try { await api('POST', '/api/v1/threads/report', { host: HOST, threads: listThreads() }); lastReport = Date.now(); }
      catch (e) { log(`report failed: ${e.message}`); }
      writeWaiting();
    }
    let res = null;
    try { res = await api('GET', `/api/v1/threads/jobs/next?host=${encodeURIComponent(HOST)}&wait=25000`, null, 40_000); }
    catch (e) { log(`poll failed: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); continue; }
    if (res?.job?.kind === 'status') {
      const j = res.job;
      try {
        const say = threadStatus(j.session_id);
        await api('POST', `/api/v1/threads/jobs/${j.id}/reply`, { text: say });
        log(`status for ${j.title}: ${say.slice(0, 80)}`);
      } catch (e) {
        log(`status ${j.id}: ${e.message}`);
        try { await api('POST', `/api/v1/threads/jobs/${j.id}/fail`, { error: 'the relay could not read it' }); } catch {}
      }
      continue;
    }
    if (res?.job) {
      const j = res.job;
      // A thread running in a session here takes it through its socket: the relay thread is not
      // woken and spends nothing (board 1357, Dec 10). Only the rest go to the relay thread.
      const live = liveSession({ cliSessionId: metaFor(j.session_id)?.cliSessionId, hostSessionId: j.session_id }, sessionRegistry(), pidAlive);
      if (live) {
        try {
          await sendToSession(live, j.message);
          await api('POST', `/api/v1/threads/jobs/${j.id}/delivered`, { delivery: 'socket' });
          log(`sent ${j.id} to ${j.title} through its session socket`);
          startReplyCheck();
          continue;
        } catch (e) { log(`socket send ${j.id}: ${e.message}; waking the relay thread`); }
      }
      // Even if a newer loop took the lock mid-poll, this job is claimed by
      // us now and must be delivered, so print it either way.
      await finish(replyTimer, 'JOB ' + JSON.stringify({ job_id: j.id, session_id: j.session_id, title: j.title, message: j.message }));
    }
  }
}


// ── guard ────────────────────────────────────────────────────────────────────
// Runs all the time (a sign in task, RELAY.md). Does nothing while the wait loop runs.

const APP_ID = (() => { try { return JSON.parse(readFileSync(join(__dirname, '..', 'pan-client-config.json'), 'utf8')).claude_app_id || ''; } catch { return ''; } })()
  || 'Claude_pzs8sxrjxfjjc!Claude';   // the Microsoft Store app's id

function pidAlive(pid) { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function waitState() {
  try {
    const pid = readFileSync(LOCK, 'utf8').trim();
    return { waitPidAlive: !!pid && pidAlive(pid), lockAgeMs: Date.now() - statSync(LOCK).mtimeMs };
  } catch { return { waitPidAlive: false, lockAgeMs: Infinity }; }
}

// Command lines of the programs named claude (the app and the Claude programs it starts).
function claudeLines() {
  return new Promise((resolve) => {
    if (platform() === 'win32') {
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { $_.CommandLine }"],
      { windowsHide: true, timeout: 20_000 }, (e, out) => resolve(e ? null : String(out).split(/\r?\n/).filter(Boolean)));
    } else {
      execFile('ps', ['-eo', 'args'], { timeout: 10_000 }, (e, out) => resolve(e ? null : String(out).split('\n').filter(l => /claude/i.test(l))));
    }
  });
}

const LINUX_APP = '/usr/lib/claude-desktop/claude-desktop';
function launchApp() {
  try {
    if (platform() === 'win32') spawn('explorer.exe', [`shell:AppsFolder\\${APP_ID}`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (platform() === 'linux' && existsSync(LINUX_APP) && process.env.DISPLAY) spawn(LINUX_APP, [], { detached: true, stdio: 'ignore' }).unref();
    else return false;
    return true;
  } catch (e) { log(`could not start the Claude app: ${e.message}`); return false; }
}

// The Claude program the app ships (newest), or one set in the config, or claude on the path.
function claudeCli() {
  try { const c = JSON.parse(readFileSync(join(__dirname, '..', 'pan-client-config.json'), 'utf8')).claude_cli; if (c) return c; } catch {}
  const appDir = platform() === 'win32' ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude')
    : platform() === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'Claude')
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Claude');
  const root = join(appDir, 'claude-code');
  let best = null, at = -1;
  for (const v of safeDir(root)) for (const h of safeDir(join(root, v))) {
    const f = join(root, v, h, platform() === 'win32' ? 'claude.exe' : 'claude');
    try { const t = statSync(f).mtimeMs; if (t > at) { at = t; best = f; } } catch {}
  }
  return best || 'claude';
}

function metaFor(sessionId) {
  const f = metaIndex().get(sessionId) || (_metaIndexAt = 0, metaIndex().get(sessionId));
  return f ? readMeta(f) : null;
}

// One message into a thread with the Claude program, resuming the thread itself. Resolves the reply.
function sendHeadless(meta, message) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^CLAUDE_?CODE|^CLAUDECODE$/.test(k)) delete env[k];   // never as a child of another session
    const p = spawn(claudeCli(), headlessArgs(meta, message), { cwd: existsSync(meta.cwd || '') ? meta.cwd : homedir(), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('no answer in 15 minutes')); }, 15 * 60_000);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch {}
      if (j && !j.is_error && typeof j.result === 'string') resolve(j.result);
      else reject(new Error((j?.result || err || `exit ${code}`).slice(0, 300)));
    });
  });
}

async function guardJob(job) {
  if (job.kind === 'status') {
    try { await api('POST', `/api/v1/threads/jobs/${job.id}/reply`, { text: threadStatus(job.session_id) }); }
    catch { try { await api('POST', `/api/v1/threads/jobs/${job.id}/fail`, { error: 'the relay could not read it' }); } catch {} }
    return;
  }
  const meta = metaFor(job.session_id);
  // Running in a session on this computer: straight into it through its socket.
  const live = liveSession({ cliSessionId: meta?.cliSessionId, hostSessionId: job.session_id }, sessionRegistry(), pidAlive);
  if (live) {
    try {
      await sendToSession(live, job.message);
      await api('POST', `/api/v1/threads/jobs/${job.id}/delivered`, { delivery: 'socket' });
      log(`sent ${job.id} to ${job.title} through its session socket`);
      startReplyCheck();
      return;
    } catch (e) { log(`socket send ${job.id}: ${e.message}; trying the other ways`); }
  }
  if (!meta?.cliSessionId) { await api('POST', `/api/v1/threads/jobs/${job.id}/fail`, { error: 'that thread is not on this computer any more' }); return; }
  const lines = await claudeLines();
  const plan = sendPlan({ open: lines == null || openInApp(meta.cliSessionId, lines), askedAt: job.created_at });
  if (plan === 'hold') { await api('POST', `/api/v1/threads/jobs/${job.id}/requeue`, { after_ms: 30_000 }); return; }
  if (plan === 'give_up') {
    await api('POST', `/api/v1/threads/jobs/${job.id}/fail`, { error: 'that thread is open in the Claude app, and the app\'s relay is down' });
    return;
  }
  await api('POST', `/api/v1/threads/jobs/${job.id}/delivered`, { delivery: 'background' });
  log(`sending ${job.id} to ${job.title} in the background`);
  try {
    const reply = await sendHeadless(meta, job.message);
    await api('POST', `/api/v1/threads/jobs/${job.id}/reply`, { text: reply });
    log(`reply posted for ${job.id} (${job.title}): ${reply.slice(0, 80)}`);
  } catch (e) {
    log(`background send ${job.id}: ${e.message}`);
    try { await api('POST', `/api/v1/threads/jobs/${job.id}/fail`, { error: `the background send failed: ${e.message.slice(0, 120)}` }); } catch {}
  }
}

async function guardLoop() {
  // One guard per computer: the sign in task starts it again every 10 minutes in case it died.
  const GLOCK = join(STATE_DIR, 'guard.lock');
  try { const p = readFileSync(GLOCK, 'utf8').trim(); if (p && p !== String(process.pid) && pidAlive(p)) { console.log(`a guard already runs (pid ${p})`); process.exit(0); } } catch {}
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(GLOCK, String(process.pid));
  log(`guard for ${HOST} on ${HUB}`);
  // Answers to messages sent through a session socket are read from the thread's transcript.
  setInterval(startReplyCheck, 5000).unref?.();
  let lastLaunchAt = 0, lastBeat = 0, lastReport = 0, appUp = null, wasUp = true;
  const busy = new Set();
  for (;;) {
    const w = waitState();
    if (!w.waitPidAlive && w.lockAgeMs > 60_000 && platform() !== 'darwin') { const l = await claudeLines(); appUp = l == null ? null : appRunning(l); }
    else appUp = null;
    const socket = sessionRegistry().length > 0;
    const plan = guardPlan({ ...w, appUp, lastLaunchAt, socket });
    if (plan.relayUp !== wasUp) { log(plan.relayUp ? 'the relay is back' : `the relay is gone (app ${appUp === false ? 'closed' : appUp ? 'open' : 'unknown'}): taking over`); wasUp = plan.relayUp; }
    if (Date.now() - lastBeat > 30_000) {
      // Sessions that take messages on their sockets reach every open thread, relay thread or not.
      try { await api('POST', '/api/v1/threads/guard', { host: HOST, relay_up: plan.relayUp || socket, app_up: appUp }); } catch (e) { log(`guard beat: ${e.message}`); }
      lastBeat = Date.now();
    }
    if (plan.launchApp && launchApp()) { lastLaunchAt = Date.now(); log('started the Claude app again'); }
    if (!plan.takeOver) { await new Promise(r => setTimeout(r, 10_000)); continue; }
    if (Date.now() - lastReport > 60_000) {
      try { await api('POST', '/api/v1/threads/report', { host: HOST, threads: listThreads() }); lastReport = Date.now(); } catch {}
      startReplyCheck();
    }
    let res = null;
    try { res = await api('GET', `/api/v1/threads/jobs/next?host=${encodeURIComponent(HOST)}&wait=20000&via=guard&app=${appUp === false ? 0 : appUp ? 1 : ''}`, null, 35_000); }
    catch (e) { log(`poll failed: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); continue; }
    if (res?.job && !busy.has(res.job.id)) {
      busy.add(res.job.id);
      guardJob(res.job).catch(e => log(`job ${res.job.id}: ${e.message}`)).finally(() => busy.delete(res.job.id));
    }
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'waiting') { writeWaiting(); console.log(readFileSync(WAITING, 'utf8')); process.exit(0); }
try {
  if (cmd === 'wait') await waitLoop();
  else if (cmd === 'guard') await guardLoop();
  else if (cmd === 'ack') {
    const [id, delivery = 'delivered', message_id = null] = args;
    await api('POST', `/api/v1/threads/jobs/${id}/delivered`, { delivery, message_id });
    console.log(`ACKED ${id}`);
  } else if (cmd === 'fail') {
    const [id, ...why] = args;
    await api('POST', `/api/v1/threads/jobs/${id}/fail`, { error: why.join(' ') || 'delivery failed' });
    console.log(`FAILED ${id}`);
  } else if (cmd === 'status') {
    const j = await api('GET', '/api/v1/threads');
    const me = (j?.relays || []).find(r => r.host === HOST);
    // The guard polls too while the wait loop is gone, so a fresh heartbeat alone is not the relay
    // (Dec 7: the in-app relay was down 14:03 to 15:0x UTC, every send to a thread open in the app
    // failed, and this still said ALIVE). The guard's own report of the wait loop decides.
    const up = !!me?.alive && me?.guard?.relay_up !== false;
    console.log(up ? `ALIVE ${HOST} (heartbeat ${Math.round(me.age_ms / 1000)}s ago)`
      : `DEAD ${HOST}${me ? (me.alive ? ' (only the guard is polling: the wait loop is gone)' : ` (last heartbeat ${Math.round(me.age_ms / 1000)}s ago)`) : ' (never seen)'}`);
    process.exit(up ? 0 : 1);
  } else if (cmd === 'threads') {
    for (const t of listThreads()) console.log(`${t.session_id}  ${t.title}`);
  } else if (cmd === 'scan') {
    const j = await api('GET', `/api/v1/threads/jobs/${args[0]}`);
    console.log(JSON.stringify(scanForReply(j.job), null, 2));
  } else if (cmd === 'peek') {
    console.log(threadStatus(args[0]));
  } else {
    console.log('usage: relay.js wait | guard | ack <job> <delivered|queued> [message_id] | fail <job> <reason> | status | threads | scan <job> | peek <session>');
    process.exit(2);
  }
} catch (e) {
  console.log(`ERROR ${e.message}`);
  process.exit(1);
}

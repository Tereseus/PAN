// "Keep the smart model ready" (the owner, Dec 3 2026: "what if you just left the terminal open...
// so you don't have to restart Claude every single time"). The smart model on the voice path was
// one fresh `claude -p` per line, and starting the program was most of the wait: Sonnet 5.5 took
// 6.5 to 7.4 s a whole answer that way, but its first word came in 1.1 to 1.3 s from one process
// kept open (hub, Dec 3, docs/SPEEDS.md "Claude kept open vs started per line").
//
// So when the person's smart model is a Claude model and the setting is on, ΠAN keeps ONE copy of
// the person's own Claude Code program running for it: the program as Anthropic publishes it,
// signed in by the person through Anthropic's own sign in (ΠAN never sees a credential), run in
// print mode with stream-json in and out, no tools, no MCP servers, no settings, no CLAUDE.md, in an
// empty folder. Each voice line for the smart model goes in as a new message; the words stream back.
//
// Nothing piles up: the program is replaced by a fresh one after MAX_TURNS lines, after IDLE_MS
// with no line (the talk has ended), when a line is cut off and its answer does not end soon, and
// when it dies. The fresh one is warmed with a one word message so the next line starts fast.
// The words are never logged, only counts and times.
//
// Setting smart_model_keep_ready: 'off' turns it off; anything else (empty included) is on, and
// it only runs when the smart model is a Claude model. Voice lines use it only for the person's
// pick (smart-model-pick.js smartModel()); when it is not ready, busy or fails before its first
// word, the line goes the old way (llm.js, one `claude -p` through the Agent SDK).
//
// When a line is cut off, the program is still busy finishing that answer (up to DRAIN_MS). A spare
// one is warmed at once (warmSpare below) and takes the next line if the first is still busy.
//
// Codex and Gemini are not kept open yet; docs/FEATURES.md says how they could be.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { get, run } from './db.js';
import { claudeProgram, claudeConfigDir } from './smart-model.js';
import { loginLimited, markLimited, clearLimited } from './claude-logins.js';
import { smartModel } from './smart-model-pick.js';
import { scrubLevel } from './scrub-level.js';
import { memoryMcpConfig, SMART_TOOLS_ALLOWED } from './memory-tool.js';
import { turnOf } from './bench-context.js';
import { recordTiming } from './voice-timing.js';

// What the smart model looked at on a turn (board 1349): each tool it used and what it asked (the
// search words, the page, the command), so the text shown on his screen can say where it came from.
const _used = new Map();   // turn -> [{ tool, what }]
/** Pure: a tool use as one short line, or null. */
export function sourceOf(name, input = {}) {
  const n = String(name || '').replace(/^mcp__[^_]+(?:_[^_]+)*__/, '');
  const i = input || {};
  const what = i.query || i.url || i.command || i.q || i.app || i.text || '';
  if (!n) return null;
  return { tool: n, what: String(what).replace(/\s+/g, ' ').slice(0, 160) };
}
export function toolsUsedIn(turn) { return (turn && _used.get(turn)) || []; }
// smart-tools.js reads it without importing this file (no import loop): web text read on a turn is outside text.
globalThis.__panToolsUsedIn = toolsUsedIn;
export function noteToolUse(turn, name, input) { noteUse(turn, name, input); }
function noteUse(turn, name, input) {
  if (!turn) return;
  const u = sourceOf(name, input);
  if (!u) return;
  const list = _used.get(turn) || [];
  if (!list.some((x) => x.tool === u.tool && x.what === u.what)) list.push(u);
  _used.set(turn, list);
  if (_used.size > 200) _used.delete(_used.keys().next().value);
}

export const READY = {
  MAX_TURNS: 8,          // lines before a fresh program (its context stays small)
  SIDE_WAIT_MS: 1500,    // a reply waits this long for a side job (talk sheet plan) to finish (readyFor)
  SPARE_WAIT_MS: 2500,   // a reply waits this long for a program that is warming up (readyFor)
  SPARE_MS: 60_000,      // a spare nobody needed is closed this long after the last cut-off
  IDLE_MS: 5 * 60_000,   // no line this long after one was answered: the talk has ended, start fresh
  DRAIN_MS: 15_000,      // a cut-off line's answer must end within this, or the program is replaced
  BOOT_MS: 60_000,       // first start after the hub boots
  CHECK_MS: 60_000,      // how often the keeper looks
  WARM_MS: 45_000,       // the warm-up line must be answered within this
  LIMIT_MS: 30 * 60_000, // Claude said the plan's limit is reached (status 429): no new program this long
};

// When Claude last said the person's plan is out of use (status 429 on the warm-up). Dec 12: the
// plan's weekly limit was reached on the evening of Dec 11 and a program was started and failed on
// every line after that, 1 to 2 s each, before the line went its usual other way.
// Kept per sign-in (claude-logins.js, board 1403): the pause belongs to the login that hit the limit,
// until the time Claude said it resets. Another sign-in takes over at once; with none left, no program
// is started until a limit passes. (Dec 12: the owner moved ΠAN to his main account and a single
// pause kept it off Claude for up to 30 min.)
function loginNow() { try { return claudeConfigDir() || 'default'; } catch { return 'default'; } }
/** Whether the sign-in ΠAN would use now is at its limit (so every sign-in is). */
export function claudeLimited(now = Date.now()) { return loginLimited(loginNow(), now); }

const SYSTEM = 'You are the smart model behind PAN, a voice assistant. Every message is one spoken turn with its own instructions: follow them. Answer in plain spoken sentences: no markdown, no lists, no headings.';

// ---- pure parts (tested in __tests__/smart-ready.test.js) ----

/** The bare Claude model name, or '' when it is not a Claude model. */
export function claudeModelName(model) {
  const m = String(model || '').trim();
  return m.startsWith('anthropic:') ? m.slice('anthropic:'.length) : '';
}

/**
 * The arguments the program runs with, after the program itself. mcp: the one ΠAN endpoint
 * (memory-tool.js, board 1243; its tools, smart-tools.js, board 1250) with its tools allowed
 * (allowed: one name, or a list), or none: no MCP servers at all.
 */
// Claude's own web search and page reader (Dec 8): asked a weather question about the season
// so far, his smart model guessed, then searched by running curl on a computer, which needed his
// yes for a plain read. They only read, so no yes; on with the tools (scrub level
// 'off' only, where his lines already go to his own Claude as they are).
export const WEB_TOOLS = ['WebSearch', 'WebFetch'];
export const WEB_RULE = ' When the answer hangs on facts you are not sure of or that change (news, the weather this week and why, prices, events), search the web first with WebSearch and read a page with WebFetch when the results are thin, then answer and say in a few words where it came from. Never search by running commands on his computers.';
export function readyArgs(modelName, system = SYSTEM, mcp = null, { web = false } = {}) {
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--model', modelName, '--system-prompt', system,
    '--tools', web ? WEB_TOOLS.join(',') : '', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp?.config || { mcpServers: {} }),
    ...(mcp || web ? ['--allowedTools', [...(mcp ? [].concat(mcp.allowed) : []), ...(web ? WEB_TOOLS : [])].join(',')] : []),
    '--no-session-persistence', '--disable-slash-commands'];
}

/** One line of stdin: a user message in the stream-json input format. */
export function userLine(text) {
  // An array is Claude content blocks as they are (photo-smart.js: an image and its question).
  return JSON.stringify({ type: 'user', message: { role: 'user', content: Array.isArray(text) ? text : String(text ?? '') } }) + '\n';
}

/**
 * One line of the program's stdout as what ΠAN needs from it:
 *   { kind: 'text', text }   a piece of the answer as it is written
 *   { kind: 'done', ok, usage, text }   the line is answered (text: the whole answer, as a backstop)
 *   null                     anything else
 */
// Where a tool call split the answer (ΠAN report 187, Dec 10): the words before it ("Let me check
// where the talks stand now.") were already said while it searched, so the spoken-sentence cap
// counts from here (router.js plainAsReply). Only a caller that asks for it gets the mark.
export const TOOL_GAP = '\u2063';

export function readLine(line) {
  let j;
  try { j = JSON.parse(String(line || '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  if (j.type === 'stream_event' && j.event?.type === 'content_block_delta' && j.event.delta?.type === 'text_delta' && j.event.delta.text) {
    return { kind: 'text', text: j.event.delta.text };
  }
  // A new message after a tool call: the words before it and after it are kept apart.
  if (j.type === 'stream_event' && j.event?.type === 'message_start') return { kind: 'turn' };
  if (j.type === 'result') {
    return { kind: 'done', ok: j.subtype === 'success' && !j.is_error, usage: j.usage || null, text: typeof j.result === 'string' ? j.result : '', subtype: j.subtype || '', status: j.api_error_status ?? null };
  }
  return null;
}

// Where a line's first words go (board 1337, Dec 10). His real smart lines took 1.3 to 2.5 s to the
// first words from this program, the made-up lines of Dec 8 0.5 s, and the talk sheet's plan on the
// same program 0.5 to 0.7 s. Each line now marks, in ms after it went in, the first thing streamed
// back (the request has started), a thinking block starting, a tool call starting, and the first
// words; each only before the first words. Logging only: nothing waits on a mark.
/**
 * Pure: what one stdout line of the program marks: 'event' (anything streamed back), 'thinking' (a
 * thinking block), 'tool' (a tool call), 'text' (words). Several can hold; [] for none.
 */
export function marksOf(line) {
  let j;
  try { j = JSON.parse(String(line || '').trim()); } catch { return []; }
  if (!j || typeof j !== 'object') return [];
  const out = new Set();
  if (j.type === 'stream_event') {
    out.add('event');
    const e = j.event || {};
    const block = e.type === 'content_block_start' ? e.content_block?.type : '';
    const delta = e.type === 'content_block_delta' ? e.delta?.type : '';
    if (block === 'thinking' || block === 'redacted_thinking' || delta === 'thinking_delta') out.add('thinking');
    if (block === 'tool_use' || block === 'server_tool_use') out.add('tool');
    if (delta === 'text_delta' && e.delta.text) out.add('text');
  } else if (j.type === 'assistant') {
    for (const c of j.message?.content || []) {
      if (c?.type === 'thinking' || c?.type === 'redacted_thinking') out.add('thinking');
      if (c?.type === 'tool_use' || c?.type === 'server_tool_use') out.add('tool');
    }
  }
  return [...out];
}
/** Pure: keeps the first time of each mark (ms after the line went in) in `marks`; returns it. */
export function noteMarks(marks, line, ms) {
  for (const k of marksOf(line)) if (marks[k] == null) marks[k] = ms;
  return marks;
}
/** Pure: the voice-timing row of one line's marks (no words). ms is the first words, as other rows. */
export function marksRow({ turn = null, device = null, caller = '', line = 0, sent = 0, marks = {}, how = null, doneMs = null } = {}) {
  const at = (k) => (Number.isFinite(marks?.[k]) ? marks[k] : null);
  return { turn, device, stage: 'smart_marks', caller: String(caller || ''), line, sent_chars: sent,
    event_ms: at('event'), thinking_ms: at('thinking'), tool_ms: at('tool'), text_ms: at('text'),
    ms: at('text'), done_ms: Number.isFinite(doneMs) ? doneMs : null, end: how || 'cut' };
}
/** Pure: the marks as one log line, times only. */
export function marksLine(marks = {}) {
  return ['event', 'thinking', 'tool', 'text'].map((k) => `${k}=${Number.isFinite(marks?.[k]) ? `${marks[k]}ms` : 'none'}`).join(' ');
}

/** Splits a growing stdout buffer into whole lines; returns [lines, rest]. */
export function splitLines(buf) {
  const parts = String(buf).split('\n');
  const rest = parts.pop();
  return [parts.filter((l) => l.trim()), rest];
}

/**
 * A line for a program that already read earlier lines: each long block it was sent before word for
 * word (the background on who he is, his notes, the place; about 19,000 of the 21,000 characters of
 * every smart line, Dec 8) is sent once, and later lines point back to it. The last `keepLast`
 * blocks (his line, the rules for this kind of line, how to answer) always go as they are.
 * `seen` is the program's own Set of block keys; it is filled in here. Pure apart from `seen`.
 */
export function trimRepeats(text, seen, { minChars = 400, keepLast = 3 } = {}) {
  if (typeof text !== 'string' || !(seen instanceof Set)) return text;
  const blocks = text.split('\n\n');
  const out = blocks.map((b, i) => {
    if (b.length < minChars || i >= blocks.length - keepLast) return b;
    const key = createHash('sha1').update(b).digest('hex');   // the whole block, word for word
    if (seen.has(key)) return `(The same as in an earlier message, unchanged: "${b.slice(0, 60).replace(/\s+/g, ' ')}...")`;
    seen.add(key);
    return b;
  });
  return out.join('\n\n');
}

/** Whether a program should be replaced now. */
export function needsFresh({ turns, usedSinceWarm, lastUsedAt, now = Date.now() }, rules = READY) {
  if (turns >= rules.MAX_TURNS) return 'turns';
  if (usedSinceWarm && lastUsedAt && now - lastUsedAt > rules.IDLE_MS) return 'idle';
  return '';
}

// ---- the program ----

/**
 * How to start the person's Claude Code: the program installed as Anthropic publishes it (`claude`
 * on the PATH, the npm package's own claude.exe on Windows), else the copy that comes inside the
 * Agent SDK (run with node, the same one Setup's sign in check uses).
 */
export function findClaude(env = process.env, exists = existsSync, platform = process.platform) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    if (platform === 'win32') {
      const exe = path.join(d, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (exists(exe)) return { cmd: exe, pre: [] };
      const direct = path.join(d, 'claude.exe');
      if (exists(direct)) return { cmd: direct, pre: [] };
    } else {
      const bin = path.join(d, 'claude');
      if (exists(bin)) return { cmd: bin, pre: [] };
    }
  }
  const cli = claudeProgram();
  return cli ? { cmd: process.execPath, pre: [cli] } : null;
}

// The tests put a fake program here (__tests__/smart-ready-spare.test.js); nothing else sets it.
export const forTests = { spawn: null, maps: () => ({ kept, next, spare }), stopAll: () => stopAll('test') };

class KeptClaude {
  constructor(model) {
    this.model = model;
    this.name = claudeModelName(model);
    this.proc = null;
    this.ready = false;      // warmed and waiting for a line
    this.busy = false;       // a line (or the warm-up) is being answered
    this.turns = 0;
    this.usedSinceWarm = false;
    this.lastUsedAt = 0;
    this.listener = null;    // gets each readLine() result while a line is out
    this.buf = '';
    this.dead = false;
    this.onReady = null;     // called once when warmed (keep(): the fresh program takes over)
    this.retire = false;     // replaced: end it when its line is answered
    this.seen = new Set();   // long blocks this program was already sent (trimRepeats)
    this.startedAt = 0;
    this.taken = false;      // a spare that was given its one line (warmSpare)
    this.closer = null;      // a spare's closing timer
  }

  start() {
    const how = findClaude();
    if (!how) { console.log('[smart-ready] the Claude program is not on this computer'); this.dead = true; return false; }
    const dir = path.join(tmpdir(), 'pan-smart-ready');
    try { mkdirSync(dir, { recursive: true }); } catch {}
    const cfg = claudeConfigDir();
    this.login = cfg || 'default';   // 'default': Claude's own folder (not run as SYSTEM)
    const env = { ...process.env, ...(cfg ? { CLAUDE_CONFIG_DIR: cfg } : {}), CLAUDE_AGENT_SDK_CLIENT_APP: 'pan-server/smart-ready',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1' };
    const t0 = Date.now();
    this.startedAt = t0;
    try {
      // His smart model may search ΠAN's memory (memory-tool.js, board 1243) and use ΠAN's own tools
      // (smart-tools.js, board 1250): only on a hub at scrub level 'off'; each line still needs a key
      // of his own turn for a tool to answer.
      const mcp = scrubLevel() === 'off' ? { config: memoryMcpConfig(), allowed: SMART_TOOLS_ALLOWED } : null;
      this.proc = (forTests.spawn || spawn)(how.cmd, [...how.pre, ...readyArgs(this.name, mcp ? SYSTEM + WEB_RULE : SYSTEM, mcp, { web: !!mcp })], { cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { console.log(`[smart-ready] could not start Claude: ${e.message}`); this.dead = true; return false; }
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      const [lines, rest] = splitLines(this.buf + d);
      this.buf = rest;
      for (const l of lines) {
        // Which tools the program really has (Dec 8: web search on, checked from its own start line).
        if (!this.toolsLogged && l.includes('"subtype":"init"')) { this.toolsLogged = true; try { const t = JSON.parse(l).tools || []; console.log(`[smart-ready] ${this.name} tools: ${t.filter((x) => !String(x).startsWith('mcp__')).join(', ') || 'none of its own'}; ${t.filter((x) => String(x).startsWith('mcp__')).length} of ΠAN's`); } catch {} }
        // A tool it used (its name only in the log, never its words); what it asked is kept for the turn (board 1349).
        if (l.includes('"type":"tool_use"')) {
          try { for (const m of l.matchAll(/"type":"tool_use","id":"[^"]*","name":"([^"]+)"/g)) console.log(`[smart-ready] ${this.name} used ${m[1]}`); } catch {}
          try {
            const j = JSON.parse(l);
            if (j.type === 'assistant') for (const c of j.message?.content || []) if (c?.type === 'tool_use') noteUse(this.turnId, c.name, c.input);
          } catch {}
        }
        // Where this line's first words go (board 1337): marked until the words come, then not read again.
        if (this.marks && this.marks.text == null) noteMarks(this.marks, l, Date.now() - this.markAt);
        const r = readLine(l); if (r && this.listener) this.listener(r);
      }
    });
    this.proc.stderr.on('data', () => {});   // never logged: it can hold the words
    this.proc.stdin.on('error', () => {});
    this.proc.on('exit', (code) => {
      this.dead = true; this.ready = false;
      if (this.listener) this.listener({ kind: 'exit', code });
      console.log(`[smart-ready] ${this.name} program ended (code ${code}) after ${this.turns} lines`);
    });
    // Warm it: one short line, so the program has started and signed in before a real line comes.
    this.busy = true;
    const done = (ok, r = null) => {
      this.listener = null; this.busy = false;
      if (ok && !this.dead) { this.ready = true; clearLimited(this.login); console.log(`[smart-ready] ${this.name} ready in ${Date.now() - t0} ms`); try { this.onReady?.(); } catch {} }
      else {
        // Why, from Claude's own answer to the warm-up line, which is ΠAN's fixed line and never his
        // words (Dec 12: every warm-up failed from the evening of Dec 11 with nothing to say why).
        const why = r ? ` (${r.kind === 'exit' ? `the program ended, code ${r.code}` : `${r.subtype || 'error'}: ${String(r.text || '').replace(/\s+/g, ' ').slice(0, 200)}`})` : ' (no answer in time)';
        console.log(`[smart-ready] ${this.name} did not warm up in ${Date.now() - t0} ms${why}`);
        if (r?.status === 429) {
          const login = this.login;
          import('./thread-relay.js').then(({ resetAt }) => resetAt(String(r.text || ''))).catch(() => null).then((at) => {
            const now = Date.now();
            // The reset time Claude gave; without one, try again after LIMIT_MS. Never more than a week.
            const until = at && at > now ? Math.min(at, now + 7 * 24 * 3600_000) : now + READY.LIMIT_MS;
            markLimited(login, until);
            const next = loginNow();
            console.log(`[smart-ready] ${this.name}: this sign-in's limit is reached until ${new Date(until).toISOString()}`
              + (next && next.toLowerCase() !== String(login).toLowerCase() ? '; the next sign-in takes over' : '; no other sign-in has room, no program until then'));
          });
        }
        this.kill();
      }
    };
    const timer = setTimeout(() => done(false), READY.WARM_MS);
    this.listener = (r) => { if (r.kind === 'done' || r.kind === 'exit') { clearTimeout(timer); done(r.kind === 'done' && r.ok, r); } };
    this.proc.stdin.write(userLine('Reply with the one word: ready.'));
    return true;
  }

  kill() {
    this.ready = false; this.dead = true;
    try { this.proc?.stdin.end(); } catch {}
    try { this.proc?.kill(); } catch {}
  }

  /** Free for a line now. */
  usable() { return this.ready && !this.busy && !this.dead; }

  /**
   * One line: yields the answer's pieces. Throws when the program fails before its first piece
   * (err.beforeFirst = true), so the caller can send the line the old way.
   */
  async *ask(text, { signal = null, usage = null, toolGap = false } = {}) {
    if (!this.usable()) { const e = new Error('smart model program not ready'); e.beforeFirst = true; throw e; }
    this.busy = true; this.turns++; this.usedSinceWarm = true;
    this.turnId = turnOf()?.turn || null;
    this.turnDevice = turnOf()?.device || null;
    const queue = []; let wake = null; let how = null; let any = false;   // how: 'done' | 'exit' | 'abort'
    const push = (r) => { queue.push(r); if (wake) { wake(); wake = null; } };
    this.listener = push;
    const onAbort = () => push({ kind: 'abort' });
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    // Long blocks it already has from an earlier line go as a pointer back (speed, Dec 8).
    let sent = text;
    if (typeof text === 'string') {
      sent = trimRepeats(text, this.seen);
      if (sent.length < text.length) console.log(`[smart-ready] ${this.name}: line ${this.turns} sent ${sent.length} of ${text.length} chars (the rest it read before)`);
    }
    const sentChars = typeof sent === 'string' ? sent.length : 0;
    this.marks = {}; this.markAt = Date.now();
    try { this.proc.stdin.write(userLine(sent)); }
    catch (e) { this.listener = null; this.busy = false; this.kill(); e.beforeFirst = true; throw e; }
    try {
      while (!how) {
        if (!queue.length) await new Promise((r) => { wake = r; });
        const r = queue.shift();
        if (r.kind === 'text') { any = true; yield r.text; }
        else if (r.kind === 'turn') { if (any) yield toolGap ? ` ${TOOL_GAP}` : ' '; }
        else if (r.kind === 'done') {
          how = 'done';
          if (usage && r.usage) { usage.input_tokens = r.usage.input_tokens || 0; usage.output_tokens = r.usage.output_tokens || 0; }
          if (!any && r.ok && r.text) { any = true; yield r.text; }   // no pieces came: the whole answer
          if (!r.ok && !any) { const e = new Error('smart model program answered with an error'); e.beforeFirst = true; throw e; }
        } else if (r.kind === 'exit') {
          how = 'exit';
          const e = new Error('smart model program ended'); e.beforeFirst = !any; throw e;
        } else if (r.kind === 'abort') {
          how = 'abort';
          const e = new Error('aborted'); e.name = 'AbortError'; throw e;
        }
      }
    } finally {
      if (signal) { try { signal.removeEventListener('abort', onAbort); } catch {} }
      this.lastUsedAt = Date.now();
      this.writeMarks(how, sentChars);
      if (how === 'done') { this.listener = null; this.busy = false; if (this.retire) this.kill(); }
      else if (how !== 'exit' && !this.dead) this.drain();   // cut off, or the reader stopped early
    }
  }

  /** One voice-timing row of where this line's first words went (board 1337). Logging only. */
  writeMarks(how, sentChars) {
    const m = this.marks;
    this.marks = null;
    if (!m || !this.turnId) return;
    try {
      recordTiming(marksRow({ turn: this.turnId, device: this.turnDevice, caller: this.caller, line: this.turns, sent: sentChars, marks: m, how,
        doneMs: how === 'done' ? Date.now() - this.markAt : null }));
      console.log(`[smart-ready] ${this.name} marks: ${marksLine(m)} (${this.caller || 'no caller'}, line ${this.turns})`);
    } catch {}
  }

  /** Wait for a cut-off answer to end before the next line; replace the program if it does not. */
  drain() {
    if (this.listener && this.listener.drained) return;
    let ended = false;
    const timer = setTimeout(() => { if (!ended) { console.log(`[smart-ready] ${this.name}: a cut-off answer did not end, starting fresh`); this.kill(); lost(this); } }, READY.DRAIN_MS);
    const l = (r) => { if (r.kind === 'done' || r.kind === 'exit') { ended = true; clearTimeout(timer); this.listener = null; this.busy = false; if (this.retire) this.kill(); } };
    l.drained = true;
    this.listener = l;
    // The next line should not wait for it: a spare (not for a side job, which ends in half a second).
    if (kept.get(this.model) === this && !SIDE_CALLERS.has(String(this.caller || ''))) warmSpare(this.model);
  }
}

// ---- the keeper ----

const kept = new Map();   // model -> KeptClaude
const next = new Map();   // model -> the fresh KeptClaude warming up to take over (after MAX_TURNS)
const spare = new Map();  // model -> the one KeptClaude warmed when a line was cut off

// ---- the spare ----
//
// A cut-off line's answer is left to end on its own (a tool it is using still finishes), and the kept
// program takes nothing until then. The next line used to go to a fresh Claude, whole answer first:
// 9.8 s to the first words against 3.3 s (21 of 325 lines, Dec 7 to 11). Now a spare is warmed the
// moment a line is cut off. It answers one line and closes; the kept program, which holds the talk so
// far, takes the lines after that. What the spare knows: everything a fresh turn's prompt carries (the
// background, the notes, the last lines of the talk), sent whole. What it does not know: the earlier
// lines' full prompts and tool results, which only the kept program read. The cut-off answer is never
// in it. One at most; closed SPARE_MS after the last cut-off when no line needed it.

/** The spare for this model while it lives, else null. */
function liveSpare(model) {
  const s = spare.get(model);
  if (s && s.dead) { clearTimeout(s.closer); spare.delete(model); return null; }
  return s || null;
}

/** A line was cut off: warm one spare, unless there is one or a replacement is already warming. */
function warmSpare(model) {
  if (!keepReadyOn() || model !== smartModel()) return;
  let s = liveSpare(model);
  if (!s) {
    const n = next.get(model);
    if (n && !n.dead) return;
    s = new KeptClaude(model);
    console.log(`[smart-ready] ${s.name}: a line was cut off, warming a spare`);
    if (!s.start()) return;
    spare.set(model, s);
  }
  if (s.taken) return;
  const mine = s;
  clearTimeout(mine.closer);
  mine.closer = setTimeout(() => { console.log(`[smart-ready] ${mine.name}: the spare was not needed, closed`); mine.kill(); liveSpare(model); }, READY.SPARE_MS);
  mine.closer.unref?.();
}

/** The spare as the kept program from now on (the kept one is gone, or had its MAX_TURNS lines). */
function promoteSpare(model) {
  const s = liveSpare(model);
  if (!s) return null;
  clearTimeout(s.closer);
  spare.delete(model);
  s.retire = false; s.taken = false;
  return s;
}

/** A cut-off answer did not end in time and the program was closed: its place is filled at once. */
function lost(k) { if (kept.get(k.model) === k) setTimeout(keep, 0).unref?.(); }

/** A program that can take a line now: the kept one (it holds the talk), else the spare. */
function freeOne(model) {
  const k = kept.get(model);
  if (k && k.usable()) return k;
  const s = liveSpare(model);
  return s && !s.taken && s.usable() ? s : null;
}

/** Whether a program for this model is free or about to be: a spare, or one warming up right now. */
function comingSoon(model, now = Date.now()) {
  const warming = (p) => !!p && !p.dead && !p.ready && p.startedAt > 0 && now - p.startedAt < 2 * READY.SPARE_WAIT_MS;
  const s = liveSpare(model);
  if (s && !s.taken && (s.usable() || warming(s))) return true;
  return warming(kept.get(model)) || warming(next.get(model));
}

/** Whether the switch is on (on unless it is 'off'). */
export function keepReadyOn() {
  try {
    const v = String(get("SELECT value FROM settings WHERE key = 'smart_model_keep_ready'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase();
    return v !== 'off';
  } catch { return true; }
}

/** Turn it on or off (the phone's Smart model settings). Off stops the program now. */
export function setKeepReady(on) {
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model_keep_ready', :v, datetime('now','localtime'))", { ':v': on ? 'on' : 'off' });
  if (!on) stopAll('turned off');
  else setTimeout(keep, 1000).unref?.();
  return !!on;
}

function stopAll(why) {
  for (const [m, s] of spare) { clearTimeout(s.closer); s.kill(); spare.delete(m); }
  for (const [m, n] of next) { n.kill(); next.delete(m); }
  for (const [m, k] of kept) { k.kill(); kept.delete(m); console.log(`[smart-ready] ${claudeModelName(m)} stopped: ${why}`); }
}

/** Start, refresh or stop the program so it matches the setting and the person's pick. */
export function keep() {
  const want = keepReadyOn() ? smartModel() : '';
  for (const [m, k] of kept) {
    if (m !== want) { k.kill(); kept.delete(m); console.log(`[smart-ready] ${claudeModelName(m)} stopped: no longer the smart model`); }
  }
  for (const [m, n] of next) if (m !== want) { n.kill(); next.delete(m); }
  for (const [m, s] of spare) if (m !== want) { clearTimeout(s.closer); s.kill(); spare.delete(m); }
  if (!claudeModelName(want)) return;
  // A program signed in to another account than the one to use now (the owner put another first, or
  // its limit was reached and the next took over, board 1403) is stopped; the right one starts below.
  const login = loginNow();
  const other = (x) => x && String(x.login || 'default').toLowerCase() !== login.toLowerCase();
  for (const [m, k] of kept) if (other(k)) { if (k.busy) k.retire = true; else k.kill(); kept.delete(m); console.log(`[smart-ready] ${k.name}: another sign-in is in use now, a fresh program`); }
  for (const [m, n] of next) if (other(n)) { n.kill(); next.delete(m); }
  for (const [m, sp] of spare) if (other(sp)) { clearTimeout(sp.closer); sp.kill(); spare.delete(m); }
  if (claudeLimited()) return;
  let k = kept.get(want);
  if (k && !k.dead) {
    const why = needsFresh(k);
    // Too many lines: the fresh program warms up first and the old one answers until then. Killed
    // first, a line in the 1.5 to 2.3 s of warming went to a fresh Claude per line, 4.8 s (dev, Dec 4).
    if (why === 'turns' && !next.has(want)) {
      console.log(`[smart-ready] ${k.name}: fresh program after ${k.turns} lines, warming it first`);
      // A spare no line has taken is that fresh program already.
      const s = liveSpare(want)?.taken === false ? promoteSpare(want) : null;
      const n = s || new KeptClaude(want);
      next.set(want, n);
      n.onReady = () => {
        next.delete(want);
        const old = kept.get(want);
        kept.set(want, n);
        if (old && old !== n) { if (old.busy) old.retire = true; else old.kill(); }
      };
      if (s) { if (s.ready) s.onReady(); }
      else if (!n.start()) next.delete(want);
    } else if (why === 'idle' && !k.busy) { console.log(`[smart-ready] ${k.name}: fresh program (the talk ended)`); k.kill(); k = null; }
  }
  const n = next.get(want);
  if (n && n.dead) next.delete(want);
  if (!k || k.dead) {
    // Its cut-off answer did not end in time: the spare takes its place.
    const s = promoteSpare(want);
    k = s || new KeptClaude(want);
    kept.set(want, k);
    if (!s) k.start();
  }
}

/**
 * The kept program for this model when a voice line may use it now, else null.
 * Only the person's pick, only voice callers, only when it is warmed and free. While it finishes a
 * cut-off answer the line waits up to SPARE_WAIT_MS for the spare (or for the kept one, whichever is
 * free first).
 */
export function readyFor(model, caller = '') {
  if (!voiceCaller(caller)) return null;
  if (!claudeModelName(model) || model !== smartModel() || !keepReadyOn()) return null;
  const k = kept.get(model);
  const run = {
    async *ask(text, opts) {
      // Busy with a side job (the talk sheet's plan, about 0.5 s): wait for it rather than start Claude
      // fresh for this line (4 s and more; bench lines back to back, Dec 8). Not free in time: the
      // caller's usual way (err.beforeFirst).
      if (!k.usable()) {
        const until = Date.now() + READY.SIDE_WAIT_MS;
        while (!k.usable() && !k.dead && Date.now() < until && !opts?.signal?.aborted) await new Promise((r) => setTimeout(r, 40));
        if (!k.usable()) { const e = new Error('smart model program still busy'); e.beforeFirst = true; throw e; }
      }
      k.caller = String(caller);
      try { yield* k.ask(text, opts); }
      finally { if (needsFresh(k)) setTimeout(keep, 500).unref?.(); }
    },
  };
  if (k && k.usable()) return run;
  if (k && k.ready && !k.dead && k.busy && waitsForSide(caller, k.caller)) return run;
  if (waitsForSpare(caller) && comingSoon(model)) return spareRun(model, caller);
  setTimeout(keep, 0).unref?.();
  return null;
}

// A call for a voice line. Never another person's turn (router.js personTurn): these programs hold
// the owner's talk.
const voiceCaller = (caller) => /^(router|routeStream)/.test(String(caller || '')) && String(caller) !== 'router-person';

/** Pure: whether a line for this caller waits for a spare: his reply, not a side job or a photo. */
export function waitsForSpare(caller) {
  return voiceCaller(caller) && !SIDE_CALLERS.has(String(caller)) && String(caller) !== 'router-photo';
}

/** A voice line on the first program that is free; fails before its first word when none is in time. */
function spareRun(model, caller) {
  return {
    async *ask(text, opts) {
      const t0 = Date.now();
      let p = freeOne(model);
      while (!p && comingSoon(model) && Date.now() - t0 < READY.SPARE_WAIT_MS && !opts?.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 40));
        p = freeOne(model);
      }
      if (!p || opts?.signal?.aborted) { const e = new Error('smart model program still busy'); e.beforeFirst = true; throw e; }
      const isSpare = liveSpare(model) === p;
      if (isSpare) { p.taken = true; p.retire = true; clearTimeout(p.closer); }   // its one line
      console.log(`[smart-ready] ${p.name}: ${isSpare ? 'the spare' : 'the kept program'} takes the line after ${Date.now() - t0} ms`);
      p.caller = String(caller);
      try { yield* p.ask(text, opts); }
      finally {
        if (isSpare && p.retire && !p.busy) p.kill();   // never left running
        liveSpare(model);
        if (kept.get(model) === p && needsFresh(p)) setTimeout(keep, 500).unref?.();
      }
    },
  };
}

/**
 * Whether a fresh Claude's answer to this call is spoken as it is written (llm.js): the same calls
 * the kept program answers.
 */
export function streamsFresh(model, caller = '') {
  return voiceCaller(caller) && !!claudeModelName(model) && model === smartModel();
}

/** Pure: whether a line for this caller waits for the program to finish what it is doing now. */
export function waitsForSide(caller, busyWith) {
  return SIDE_CALLERS.has(String(busyWith || '')) && !SIDE_CALLERS.has(String(caller || ''));
}
// Calls on the kept program that are not his reply: short, and nothing waits on them.
const SIDE_CALLERS = new Set(['router-talk-sheet-plan', 'router-say-share']);

/** Whether the kept program for this model could take a voice line right now (smart-early.js). */
export function keptFree(model) {
  if (!claudeModelName(model) || model !== smartModel() || !keepReadyOn()) return false;
  const k = kept.get(model);
  return !!(k && k.usable());
}

/** What the Settings screen shows. */
export function keepReadyState() {
  const m = smartModel();
  const k = kept.get(m);
  return { on: keepReadyOn(), claude: !!claudeModelName(m), running: !!(k && !k.dead), ready: !!(k && k.ready), limited: claudeLimited() };
}

let started = false;
/** Called once at boot (server.js imports llm.js, which imports this). */
export function startKeeper() {
  if (started || process.env.PAN_NO_SMART_READY === '1') return;
  started = true;
  setTimeout(keep, READY.BOOT_MS).unref?.();
  setInterval(keep, READY.CHECK_MS).unref?.();
  const stop = () => stopAll('PAN is stopping');
  process.once('exit', stop);
}

// Only the running server keeps a program open (Craft, or the dev server), never a test or a tool
// that happens to import llm.js.
if ((process.env.PAN_CRAFT === '1' || process.env.PAN_DEV === '1') && !process.env.NODE_TEST_CONTEXT) startKeeper();

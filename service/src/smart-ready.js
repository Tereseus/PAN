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
// Codex and Gemini are not kept open yet; docs/FEATURES.md says how they could be.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { get, run } from './db.js';
import { claudeProgram, claudeConfigDir } from './smart-model.js';
import { smartModel } from './smart-model-pick.js';
import { scrubLevel } from './scrub-level.js';
import { memoryMcpConfig, SMART_TOOLS_ALLOWED } from './memory-tool.js';

export const READY = {
  MAX_TURNS: 8,          // lines before a fresh program (its context stays small)
  IDLE_MS: 5 * 60_000,   // no line this long after one was answered: the talk has ended, start fresh
  DRAIN_MS: 15_000,      // a cut-off line's answer must end within this, or the program is replaced
  BOOT_MS: 60_000,       // first start after the hub boots
  CHECK_MS: 60_000,      // how often the keeper looks
  WARM_MS: 45_000,       // the warm-up line must be answered within this
};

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
export function readyArgs(modelName, system = SYSTEM, mcp = null) {
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--model', modelName, '--system-prompt', system,
    '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp?.config || { mcpServers: {} }),
    ...(mcp ? ['--allowedTools', [].concat(mcp.allowed).join(',')] : []),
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
    return { kind: 'done', ok: j.subtype === 'success' && !j.is_error, usage: j.usage || null, text: typeof j.result === 'string' ? j.result : '' };
  }
  return null;
}

/** Splits a growing stdout buffer into whole lines; returns [lines, rest]. */
export function splitLines(buf) {
  const parts = String(buf).split('\n');
  const rest = parts.pop();
  return [parts.filter((l) => l.trim()), rest];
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
  }

  start() {
    const how = findClaude();
    if (!how) { console.log('[smart-ready] the Claude program is not on this computer'); this.dead = true; return false; }
    const dir = path.join(tmpdir(), 'pan-smart-ready');
    try { mkdirSync(dir, { recursive: true }); } catch {}
    const cfg = claudeConfigDir();
    const env = { ...process.env, ...(cfg ? { CLAUDE_CONFIG_DIR: cfg } : {}), CLAUDE_AGENT_SDK_CLIENT_APP: 'pan-server/smart-ready',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1' };
    const t0 = Date.now();
    try {
      // His smart model may search ΠAN's memory (memory-tool.js, board 1243) and use ΠAN's own tools
      // (smart-tools.js, board 1250): only on a hub at scrub level 'off'; each line still needs a key
      // of his own turn for a tool to answer.
      const mcp = scrubLevel() === 'off' ? { config: memoryMcpConfig(), allowed: SMART_TOOLS_ALLOWED } : null;
      this.proc = spawn(how.cmd, [...how.pre, ...readyArgs(this.name, SYSTEM, mcp)], { cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { console.log(`[smart-ready] could not start Claude: ${e.message}`); this.dead = true; return false; }
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      const [lines, rest] = splitLines(this.buf + d);
      this.buf = rest;
      for (const l of lines) { const r = readLine(l); if (r && this.listener) this.listener(r); }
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
    const done = (ok) => {
      this.listener = null; this.busy = false;
      if (ok && !this.dead) { this.ready = true; console.log(`[smart-ready] ${this.name} ready in ${Date.now() - t0} ms`); try { this.onReady?.(); } catch {} }
      else { console.log(`[smart-ready] ${this.name} did not warm up in ${Date.now() - t0} ms`); this.kill(); }
    };
    const timer = setTimeout(() => done(false), READY.WARM_MS);
    this.listener = (r) => { if (r.kind === 'done' || r.kind === 'exit') { clearTimeout(timer); done(r.kind === 'done' && r.ok); } };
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
  async *ask(text, { signal = null, usage = null } = {}) {
    if (!this.usable()) { const e = new Error('smart model program not ready'); e.beforeFirst = true; throw e; }
    this.busy = true; this.turns++; this.usedSinceWarm = true;
    const queue = []; let wake = null; let how = null; let any = false;   // how: 'done' | 'exit' | 'abort'
    const push = (r) => { queue.push(r); if (wake) { wake(); wake = null; } };
    this.listener = push;
    const onAbort = () => push({ kind: 'abort' });
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    try { this.proc.stdin.write(userLine(text)); }
    catch (e) { this.listener = null; this.busy = false; this.kill(); e.beforeFirst = true; throw e; }
    try {
      while (!how) {
        if (!queue.length) await new Promise((r) => { wake = r; });
        const r = queue.shift();
        if (r.kind === 'text') { any = true; yield r.text; }
        else if (r.kind === 'turn') { if (any) yield ' '; }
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
      if (how === 'done') { this.listener = null; this.busy = false; if (this.retire) this.kill(); }
      else if (how !== 'exit' && !this.dead) this.drain();   // cut off, or the reader stopped early
    }
  }

  /** Wait for a cut-off answer to end before the next line; replace the program if it does not. */
  drain() {
    if (this.listener && this.listener.drained) return;
    let ended = false;
    const timer = setTimeout(() => { if (!ended) { console.log(`[smart-ready] ${this.name}: a cut-off answer did not end, starting fresh`); this.kill(); } }, READY.DRAIN_MS);
    const l = (r) => { if (r.kind === 'done' || r.kind === 'exit') { ended = true; clearTimeout(timer); this.listener = null; this.busy = false; if (this.retire) this.kill(); } };
    l.drained = true;
    this.listener = l;
  }
}

// ---- the keeper ----

const kept = new Map();   // model -> KeptClaude
const next = new Map();   // model -> the fresh KeptClaude warming up to take over (after MAX_TURNS)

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
  if (!claudeModelName(want)) return;
  let k = kept.get(want);
  if (k && !k.dead) {
    const why = needsFresh(k);
    // Too many lines: the fresh program warms up first and the old one answers until then. Killed
    // first, a line in the 1.5 to 2.3 s of warming went to a fresh Claude per line, 4.8 s (dev, Dec 4).
    if (why === 'turns' && !next.has(want)) {
      console.log(`[smart-ready] ${k.name}: fresh program after ${k.turns} lines, warming it first`);
      const n = new KeptClaude(want);
      next.set(want, n);
      n.onReady = () => {
        next.delete(want);
        const old = kept.get(want);
        kept.set(want, n);
        if (old && old !== n) { if (old.busy) old.retire = true; else old.kill(); }
      };
      if (!n.start()) next.delete(want);
    } else if (why === 'idle' && !k.busy) { console.log(`[smart-ready] ${k.name}: fresh program (the talk ended)`); k.kill(); k = null; }
  }
  const n = next.get(want);
  if (n && n.dead) next.delete(want);
  if (!k || k.dead) {
    k = new KeptClaude(want);
    kept.set(want, k);
    k.start();
  }
}

/**
 * The kept program for this model when a voice line may use it now, else null.
 * Only the person's pick, only voice callers, only when it is warmed and free.
 */
export function readyFor(model, caller = '') {
  if (!/^(router|routeStream)/.test(String(caller))) return null;
  if (!claudeModelName(model) || model !== smartModel() || !keepReadyOn()) return null;
  const k = kept.get(model);
  if (!k || !k.usable()) { setTimeout(keep, 0).unref?.(); return null; }
  return {
    async *ask(text, opts) {
      try { yield* k.ask(text, opts); }
      finally { if (needsFresh(k)) setTimeout(keep, 500).unref?.(); }
    },
  };
}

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
  return { on: keepReadyOn(), claude: !!claudeModelName(m), running: !!(k && !k.dead), ready: !!(k && k.ready) };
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

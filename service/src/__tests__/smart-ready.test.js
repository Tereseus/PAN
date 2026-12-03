// smart-ready.js pure parts: the program's arguments, the stream-json lines in and out, and when a
// kept program is replaced. No real Claude is started.
import assert from 'node:assert/strict';
import path from 'node:path';
import { claudeModelName, readyArgs, userLine, readLine, splitLines, needsFresh, findClaude, READY } from '../smart-ready.js';

// Only Claude models are kept open.
assert.equal(claudeModelName('anthropic:claude-sonnet-5-5'), 'claude-sonnet-5-5');
assert.equal(claudeModelName('openrouter:deepseek/x'), '');
assert.equal(claudeModelName(''), '');

// The program runs in print mode, stream-json both ways, no tools, no MCP servers, no settings.
const a = readyArgs('claude-sonnet-5-5', 'S');
for (const f of ['-p', '--verbose', '--include-partial-messages', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(a.includes(f), f);
assert.equal(a[a.indexOf('--input-format') + 1], 'stream-json');
assert.equal(a[a.indexOf('--output-format') + 1], 'stream-json');
assert.equal(a[a.indexOf('--model') + 1], 'claude-sonnet-5-5');
assert.equal(a[a.indexOf('--system-prompt') + 1], 'S');
assert.equal(a[a.indexOf('--tools') + 1], '');
assert.equal(a[a.indexOf('--setting-sources') + 1], '');
assert.deepEqual(JSON.parse(a[a.indexOf('--mcp-config') + 1]), { mcpServers: {} });

// One user message per line, ending in a newline, quotes and new lines kept inside the JSON.
const u = userLine('he said "hi"\nthen left');
assert.ok(u.endsWith('\n') && u.indexOf('\n') === u.length - 1, 'one line');
assert.deepEqual(JSON.parse(u), { type: 'user', message: { role: 'user', content: 'he said "hi"\nthen left' } });

// The program's lines: pieces of text, the end of an answer, everything else ignored.
assert.deepEqual(readLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Tokyo' } } })), { kind: 'text', text: 'Tokyo' });
assert.equal(readLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } } })), null);
assert.equal(readLine(JSON.stringify({ type: 'system', subtype: 'init' })), null);
assert.equal(readLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Tokyo.' }] } })), null, 'the whole message is not a second copy');
assert.deepEqual(readLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Tokyo.', usage: { input_tokens: 9, output_tokens: 3 } })),
  { kind: 'done', ok: true, usage: { input_tokens: 9, output_tokens: 3 }, text: 'Tokyo.' });
assert.equal(readLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true })).ok, false);
assert.equal(readLine('not json'), null);
assert.equal(readLine(''), null);

// stdout comes in any size of piece: whole lines out, the rest kept for the next piece.
let [lines, rest] = splitLines('{"a":1}\n{"b"');
assert.deepEqual(lines, ['{"a":1}']); assert.equal(rest, '{"b"');
[lines, rest] = splitLines(rest + ':2}\n\n');
assert.deepEqual(lines, ['{"b":2}']); assert.equal(rest, '');

// A fresh program after MAX_TURNS lines, or when the talk has ended (idle after being used).
const now = 1_000_000_000;
assert.equal(needsFresh({ turns: READY.MAX_TURNS, usedSinceWarm: true, lastUsedAt: now, now }), 'turns');
assert.equal(needsFresh({ turns: 2, usedSinceWarm: true, lastUsedAt: now - READY.IDLE_MS - 1, now }), 'idle');
assert.equal(needsFresh({ turns: 2, usedSinceWarm: true, lastUsedAt: now - 1000, now }), '');
assert.equal(needsFresh({ turns: 0, usedSinceWarm: false, lastUsedAt: 0, now }), '', 'a warm program nobody used stays');

// The person's own Claude Code, as Anthropic installs it, is found on the PATH first.
const exe = path.join('C:\\npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
assert.deepEqual(findClaude({ PATH: 'C:\\npm' }, (p) => p === exe, 'win32'), { cmd: exe, pre: [] });
const bin = path.join('/usr/bin', 'claude');
assert.deepEqual(findClaude({ PATH: '/usr/bin' }, (p) => p === bin, 'linux'), { cmd: bin, pre: [] });

console.log('smart-ready ok');

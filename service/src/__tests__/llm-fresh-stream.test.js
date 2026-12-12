// A fresh Claude's answer to a voice line comes out as it is written (llm.js freshClaudeStream), with
// a fake Agent SDK: no real Claude, an empty data folder.
// Usage: node service/src/__tests__/llm-fresh-stream.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-fresh-'));
process.env.PAN_NO_SMART_READY = '1';
const { freshClaudeStream } = await import('../llm.js');
const { TOOL_GAP } = await import('../smart-ready.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const word = (text) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const start = { type: 'stream_event', event: { type: 'message_start' } };
const whole = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const result = (text) => ({ type: 'result', subtype: 'success', result: text, usage: { input_tokens: 1, output_tokens: 1 } });
const base = { model: 'anthropic:claude-sonnet-5-5', caller: 'router-smart-more', timeout: 2000 };
const all = async (events, more = {}) => { let t = ''; for await (const c of freshClaudeStream('hi', { ...base, ...more, query: async function* () { yield* events; } })) t += c; return t; };

test('the words once, not again from the whole message or the result', async () => {
  assert.equal(await all([start, word('One '), word('two.'), whole('One two.'), result('One two.')]), 'One two.');
});
test('the first word comes before the answer is done', async () => {
  const t0 = Date.now(); let first = null;
  for await (const c of freshClaudeStream('hi', { ...base, query: async function* () { yield start; yield word('a'); await wait(300); yield word('b'); yield result('ab'); } })) first ??= Date.now() - t0;
  assert.ok(first < 200, `first word at ${first} ms`);
});
test('words before and after a tool call are kept apart', async () => {
  const ev = [start, word('Let me check.'), start, word('It is five.'), result('It is five.')];
  assert.equal(await all(ev), 'Let me check. It is five.');
  assert.equal(await all(ev, { toolGap: true }), `Let me check. ${TOOL_GAP}It is five.`);
});
test('no pieces came: the whole answer; nothing at all: nothing', async () => {
  assert.equal(await all([whole('All of it.'), result('All of it.')]), 'All of it.');
  assert.equal(await all([{ type: 'result', subtype: 'error_max_turns' }]), '');
});
test('a failure before the first word is thrown, for the next model in the chain', async () => {
  await assert.rejects(async () => { for await (const c of freshClaudeStream('hi', { ...base, query: async function* () { throw new Error('not signed in'); } })) void c; }, /not signed in/);
});
test('cut off: it stops at once and no more comes out, and the program is left to end its tool', async () => {
  const ac = new AbortController(); let ended = false, opts = null, out = '';
  const q = async function* ({ options }) { opts = options; yield start; yield word('a '); await wait(150); yield word('LATE'); yield result('x'); ended = true; };
  const t0 = Date.now();
  await assert.rejects(async () => { for await (const c of freshClaudeStream('hi', { ...base, signal: ac.signal, query: q })) { out += c; setTimeout(() => ac.abort(), 10); } }, { name: 'AbortError' });
  assert.ok(Date.now() - t0 < 120); assert.equal(out, 'a ');
  assert.equal(opts.abortController.signal.aborted, false);
  await wait(250); assert.equal(ended, true); assert.equal(out, 'a ');
});
test('already cut off: no Claude is started', async () => {
  const ac = new AbortController(); ac.abort(); let started = false;
  await assert.rejects(async () => { for await (const c of freshClaudeStream('hi', { ...base, signal: ac.signal, query: async function* () { started = true; } })) void c; }, { name: 'AbortError' });
  assert.equal(started, false);
});
test('the time limit stops the program, even when the reader left early', async () => {
  let opts = null;
  const q = async function* ({ options }) { opts = options; yield start; yield word('a'); await wait(400); yield result('a'); };
  for await (const c of freshClaudeStream('hi', { ...base, timeout: 120, query: q })) { void c; break; }
  assert.equal(opts.abortController.signal.aborted, false);
  await wait(180); assert.equal(opts.abortController.signal.aborted, true);
  await assert.rejects(async () => { for await (const c of freshClaudeStream('hi', { ...base, timeout: 100, query: q })) void c; }, /SDK timeout/);
});
test('the program gets nothing more than before, only its words as they come', async () => {
  let opts = null;
  for await (const c of freshClaudeStream('hi', { ...base, query: async function* ({ options }) { opts = options; yield result('x'); } })) void c;
  assert.equal(opts.includePartialMessages, true);
  assert.deepEqual(opts.tools, []); assert.deepEqual(opts.mcpServers, {}); assert.deepEqual(opts.settingSources, []);
  assert.equal(opts.maxTurns, 1); assert.equal(opts.model, 'claude-sonnet-5-5');
});

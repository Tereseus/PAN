// Where a kept program's line spends its time before the first words (smart-ready.js marks, board
// 1337): the first streamed event, thinking, a tool call, the first words. Pure: made-up stream-json
// lines, no Claude started. Run with: node --test src/__tests__/smart-ready-marks.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { marksOf, noteMarks, marksRow, marksLine } from '../smart-ready.js';

const ev = (event) => JSON.stringify({ type: 'stream_event', event });

test('each stdout line says what it marks', () => {
  assert.deepEqual(marksOf(ev({ type: 'message_start', message: {} })), ['event']);
  assert.deepEqual(marksOf(ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })).sort(), ['event', 'thinking']);
  assert.deepEqual(marksOf(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } })).sort(), ['event', 'thinking']);
  assert.deepEqual(marksOf(ev({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'x', name: 'mcp__panmem__search_memory', input: {} } })).sort(), ['event', 'tool']);
  assert.deepEqual(marksOf(ev({ type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', id: 'y', name: 'web_search' } })).sort(), ['event', 'tool']);
  assert.deepEqual(marksOf(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sure.' } })).sort(), ['event', 'text']);
  // An empty piece of words is not the first words.
  assert.deepEqual(marksOf(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '' } })), ['event']);
  // The whole assistant message after a tool call also says a tool was used.
  assert.deepEqual(marksOf(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'phone_read', input: {} }] } })), ['tool']);
  assert.deepEqual(marksOf(JSON.stringify({ type: 'system', subtype: 'init', tools: [] })), []);
  assert.deepEqual(marksOf(JSON.stringify({ type: 'result', subtype: 'success', result: 'x' })), []);
  assert.deepEqual(marksOf('not json'), []);
  assert.deepEqual(marksOf(''), []);
});

test('only the first time of each mark is kept', () => {
  const m = {};
  noteMarks(m, ev({ type: 'message_start' }), 410);
  noteMarks(m, ev({ type: 'content_block_start', content_block: { type: 'thinking' } }), 430);
  noteMarks(m, ev({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'a' } }), 900);
  noteMarks(m, ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Let me check.' } }), 1600);
  noteMarks(m, ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: ' More.' } }), 1700);
  assert.deepEqual(m, { event: 410, thinking: 430, text: 1600 });
});

test('the voice-timing row: times only, never the words', () => {
  const row = marksRow({ turn: 't1', device: 'pixel-test', caller: 'router-smart-more', line: 3, sent: 9000, marks: { event: 410, thinking: 430, text: 1600 }, how: 'done', doneMs: 2900 });
  assert.deepEqual(row, { turn: 't1', device: 'pixel-test', stage: 'smart_marks', caller: 'router-smart-more', line: 3, sent_chars: 9000,
    event_ms: 410, thinking_ms: 430, tool_ms: null, text_ms: 1600, ms: 1600, done_ms: 2900, end: 'done' });
  // A line the reader stopped before its end, with no words yet.
  const cut = marksRow({ turn: 't2', marks: { event: 500, tool: 520 } });
  assert.equal(cut.end, 'cut');
  assert.equal(cut.ms, null);
  assert.equal(cut.tool_ms, 520);
  assert.equal(cut.done_ms, null);
  assert.equal(marksLine({ event: 410, text: 1600 }), 'event=410ms thinking=none tool=none text=1600ms');
});

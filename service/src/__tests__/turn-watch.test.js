// Every model call that overlaps one of his turns is written into that turn's rows (board 1179).
// Usage: node service/src/__tests__/turn-watch.test.js
import { mkdtempSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const dir = mkdtempSync(join(tmpdir(), 'pan-turnwatch-'));
process.env.PAN_DATA_DIR = dir;
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { turnBegan, turnEnded, turnsDuring, noteModelCall, _resetTurnWatch } = await import('../turn-watch.js');
const { benchContext } = await import('../bench-context.js');

let failed = 0;
async function test(name, fn) { _resetTurnWatch(); try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await test('a call from outside, during a turn: a background row on that turn', () => {
  turnBegan('t1', 'car', false, 1000);
  turnEnded('t1', 5000);
  const rows = noteModelCall({ caller: 'steward', model: 'ollama:gemma', started_at: 2000, input_tokens: 300, now: 4000 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].turn, 't1');
  assert.equal(rows[0].stage, 'background');
  assert.equal(rows[0].caller, 'steward');
  assert.equal(rows[0].overlap_ms, 2000);
  assert.equal(rows[0].fresh, 300);
});

await test('a call well after the turn: nothing', () => {
  turnBegan('t2', 'car', false, 1000);
  turnEnded('t2', 2000);
  assert.equal(noteModelCall({ caller: 'steward', model: 'm', started_at: 6000, now: 7000 }).length, 0);
});

await test('3 s after the turn still counts', () => {
  turnBegan('t3', 'car', false, 1000);
  turnEnded('t3', 2000);
  assert.equal(turnsDuring(4000, 4500).length, 1);
});

await test('inside a turn: the answer itself is not logged, a side call is', async () => {
  turnBegan('t4', 'car', false, Date.now() - 1000);
  await benchContext.run({ turn: 't4', device: 'car' }, async () => {
    assert.equal(noteModelCall({ caller: 'router', model: 'm', started_at: Date.now() - 500 }).length, 0);
    const rows = noteModelCall({ caller: 'topic', model: 'm', started_at: Date.now() - 500 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].stage, 'side_call');
    assert.equal(rows[0].turn, 't4');
  });
});

await test('no start time: nothing', () => {
  turnBegan('t5', 'car', false, 1000);
  assert.equal(noteModelCall({ caller: 'x', model: 'm' }).length, 0);
});

await test('rows land in the voice timing file', async () => {
  await new Promise((r) => setTimeout(r, 300));
  const { timingFile } = await import('../voice-timing.js');
  const text = readFileSync(timingFile(), 'utf8');
  assert.match(text, /"stage":"background"/);
  assert.match(text, /"stage":"side_call"/);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

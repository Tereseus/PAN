// Background model work waits while a voice turn runs; a call inside a turn never waits (board 1179).
// Usage: node service/src/__tests__/background-waits.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-bgwait-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { voiceBusy, waitForQuietVoice } = await import('../hub-llm.js');
const { benchContext } = await import('../bench-context.js');

let failed = 0;
async function test(name, fn) {
  globalThis.__panTurnsRunning = 0; globalThis.__panTurnEndedAt = 0;
  try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); }
}

await test('quiet: no wait', async () => {
  assert.equal(voiceBusy(), false);
  assert.ok(await waitForQuietVoice(null, { pollMs: 10 }) < 50);
});

await test('a turn running: waits until it ends and 3 s after', async () => {
  globalThis.__panTurnsRunning = 1;
  assert.equal(voiceBusy(), true);
  setTimeout(() => { globalThis.__panTurnsRunning = 0; globalThis.__panTurnEndedAt = Date.now() - 2900; }, 100);
  const waited = await waitForQuietVoice(null, { pollMs: 20 });
  assert.ok(waited >= 100 && waited < 1000, `waited ${waited}`);
});

await test('just after a turn: still busy', async () => {
  globalThis.__panTurnEndedAt = Date.now();
  assert.equal(voiceBusy(), true);
  assert.equal(voiceBusy(Date.now() + 3100), false);
});

await test('inside a turn: never waits on itself', async () => {
  globalThis.__panTurnsRunning = 1;
  const waited = await benchContext.run({ turn: 't1', device: 'd' }, () => waitForQuietVoice(null, { pollMs: 10, maxMs: 2000 }));
  assert.equal(waited, 0);
});

await test('gives up after maxMs', async () => {
  globalThis.__panTurnsRunning = 1;
  const waited = await waitForQuietVoice(null, { pollMs: 10, maxMs: 120 });
  assert.ok(waited >= 120 && waited < 500, `waited ${waited}`);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

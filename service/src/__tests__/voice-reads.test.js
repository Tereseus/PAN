import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pan-reads-'));
process.env.PAN_DATA_DIR = dir;
const { benchContext, turnOf, isBench } = await import('../bench-context.js');
const { noteReads, readsFromTimings, timingFile } = await import('../voice-timing.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a model call inside a turn logs what it read fresh and from the cache; outside a turn, nothing', async () => {
  noteReads({ server: 'hub', fresh: 10, read_ms: 100 });
  assert.equal(turnOf(), null);
  await benchContext.run({ turn: 't1', device: 'phone-x' }, async () => {
    assert.deepEqual(turnOf(), { turn: 't1', device: 'phone-x' });
    assert.equal(isBench(), false, 'a real turn is not a bench turn');
    await sleep(1); // still the same turn after an await
    noteReads({ server: 'hub', slot: 0, ...readsFromTimings({ cache_n: 480, prompt_n: 26, prompt_ms: 52.4, predicted_n: 30, predicted_ms: 1250 }) });
  });
  await sleep(50);
  const rows = readFileSync(timingFile(Date.now(), false, dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1, 'the call outside a turn wrote nothing');
  const r = rows[0];
  assert.equal(r.stage, 'reads');
  assert.equal(r.turn, 't1');
  assert.equal(r.cached, 480);
  assert.equal(r.fresh, 26);
  assert.equal(r.read_per_s, 496);
  assert.equal(r.write_per_s, 24);
});

test('a bench turn logs to the bench file', async () => {
  await benchContext.run({ bench: true, turn: 't2', device: 'convbench' }, async () => {
    noteReads({ server: 'ollama', fresh: 300, read_ms: 600 });
  });
  await sleep(50);
  assert.ok(existsSync(timingFile(Date.now(), true, dir)));
});

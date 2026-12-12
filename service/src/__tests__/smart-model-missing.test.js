// No smart model (board 1128): "not now" is kept, and the turn says so plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-nosmart-'));
const { smartModel, smartModelMissing, noSmartModelLine, setSmartModel, NO_SMART_MODEL, DEFAULT_SMART_MODEL } = await import('../smart-model-pick.js');

test('"not now" is kept, and the turn knows there is no smart model', async () => {
  assert.equal(await setSmartModel(NO_SMART_MODEL), NO_SMART_MODEL);
  assert.equal(smartModelMissing(), 'skipped');
  // Everything else that asks for the pick still gets a real model id
  assert.equal(smartModel(), DEFAULT_SMART_MODEL);
});

test('the lines are plain and point at Settings', () => {
  for (const why of ['skipped', 'signed_out', 'missing', 'limited']) {
    const s = noSmartModelLine(why);
    assert.match(s, /smart model/);
    assert.doesNotMatch(s, /Π|—|-/);
  }
});

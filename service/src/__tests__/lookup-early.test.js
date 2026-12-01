// A world question to ΠAN is looked up while the phone waits to be sure he is done (router.js
// lookupEarly, board 1193). Fresh database; only offline Wikipedia is on and there is no library,
// so nothing is searched on the web. Made-up lines only.
// Usage: node --test service/src/__tests__/lookup-early.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-early-'));
process.env.PAN_DEV = '1';
const { run } = await import('../db.js');
const { lookupEarly } = await import('../router.js');
const set = (k, v) => run("INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)", { ':k': k, ':v': v });

test('off when no lookup is switched on', () => {
  set('wiki_lookup', 'off'); set('web_lookup', 'off');
  assert.equal(lookupEarly('Pan, how tall is the tallest lighthouse in the world?', 'phone-test'), null);
});

test('a world question to ΠAN starts once, and the same line shares it', async () => {
  set('wiki_lookup', 'all'); set('web_lookup', 'off');
  const a = lookupEarly('Pan, how tall is the tallest lighthouse in the world?', 'phone-test');
  assert.ok(a, 'started');
  assert.equal(lookupEarly('Pan, how tall is the tallest lighthouse in the world?', 'phone-test'), a);
  await a;
});

test('not for room talk, an opinion, a lesson or a short line', () => {
  set('wiki_lookup', 'all'); set('web_lookup', 'off');
  assert.equal(lookupEarly('how tall is the tallest lighthouse in the world', 'phone-test'), null, 'no talk and no name');
  assert.equal(lookupEarly('Pan, what do you think of my new haircut?', 'phone-test'), null, 'opinion');
  assert.equal(lookupEarly('Pan, teach me to tie a bowline, step by step.', 'phone-test'), null, 'lesson');
  assert.equal(lookupEarly('Pan, weather?', 'phone-test'), null, 'short');
});

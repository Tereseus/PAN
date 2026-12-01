// A lesson's step ends with a check he is following (board 1124). Usage: node service/src/__tests__/teach-check.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-teachcheck-'));
process.env.PAN_DEV = '1';
const assert = (await import('node:assert/strict')).default;
const { withTeachCheck } = await import('../router.js');
async function* pieces(...p) { for (const x of p) yield x; }
async function all(g) { let s = ''; for await (const x of g) s += x; return s; }
let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await test('a step gets the check', async () => {
  assert.equal(await all(withTeachCheck(pieces('Make a loop ', 'with the rope.'), 'Okay, ready.')), "Make a loop with the rope. Tell me when that's done.");
});
await test('a word explained gets Got it', async () => {
  assert.equal(await all(withTeachCheck(pieces('It is the long end of the rope.'), "What's the standing part?")), 'It is the long end of the rope. Got it?');
});
await test('a reply that already asks, a quiet reply, the end of a lesson: nothing added', async () => {
  assert.equal(await all(withTeachCheck(pieces('Is the loop on top?'), 'done')), 'Is the loop on top?');
  assert.equal(await all(withTeachCheck(pieces('[AMBIENT]'), 'x')), '[AMBIENT]');
  assert.equal(await all(withTeachCheck(pieces('Pull it tight. You are finished, well done.'), 'done')), 'Pull it tight. You are finished, well done.');
  assert.equal(await all(withTeachCheck(pieces(''), 'x')), '');
});
await test('its own check without a question mark: nothing added', async () => {
  assert.equal(await all(withTeachCheck(pieces('Pull the dipstick out. Tell me when that is done.'), 'done')), 'Pull the dipstick out. Tell me when that is done.');
});
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

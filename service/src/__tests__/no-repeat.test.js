// A reply that opens with a sentence ΠAN just said is asked again once (board 1188).
// Usage: node service/src/__tests__/no-repeat.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-norepeat-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { noRepeat, recentPanLines } = await import('../router.js');

let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }
async function* pieces(...p) { for (const x of p) yield x; }
async function all(g) { let s = ''; for await (const x of g) s += x; return s; }

const history = "You: that is not what I asked\nPAN: I got that wrong. You've been building the shed since spring, but you haven't said what it's for.\nYou: it's for the bikes";

await test('the PAN lines of the talk', () => {
  assert.deepEqual(recentPanLines(history), ["I got that wrong. You've been building the shed since spring, but you haven't said what it's for."]);
});

await test('a repeat is asked again with a note', async () => {
  const notes = [];
  const make = (note) => { notes.push(note); return note ? pieces('Got it, ', 'the shed is for the bikes.') : pieces('I got that ', 'wrong. You have been building the shed since spring.'); };
  assert.equal(await all(noRepeat(make, recentPanLines(history))), 'Got it, the shed is for the bikes.');
  assert.equal(notes.length, 2);
  assert.match(notes[1], /You just said "I got that wrong\."/);
});

await test('a new reply streams as it was', async () => {
  let calls = 0;
  const make = () => { calls++; return pieces('Sure. ', 'It is for the bikes.'); };
  assert.equal(await all(noRepeat(make, recentPanLines(history))), 'Sure. It is for the bikes.');
  assert.equal(calls, 1);
});

await test('no talk: no check', async () => {
  assert.equal(await all(noRepeat(() => pieces('I got that wrong.'), [])), 'I got that wrong.');
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

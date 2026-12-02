// A voice turn's done event kept for a device whose reply stream got stuck (turn-results.js, car
// Dec 2). Runs standalone, no server needed.
// Usage: node service/src/__tests__/turn-results.test.js

import { turnResults } from '../turn-results.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}: ${err.message}`); }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

const DONE = { type: 'done', result: { intent: 'ambient', response: '', reason: 'not_addressed' } };

test('a turn that arrived and has not ended is running', () => {
  const r = turnResults();
  r.begin('car', 'k1');
  eq(r.get('car', 'k1'), { state: 'running' });
});

test('the done event sent is what a stuck device gets', () => {
  const r = turnResults();
  r.begin('car', 'k1');
  r.finish('car', 'k1', DONE);
  eq(r.get('car', 'k1'), { state: 'done', done: DONE });
});

test('another device never reads it', () => {
  const r = turnResults();
  r.begin('car', 'k1');
  r.finish('car', 'k1', DONE);
  eq(r.get('pixel', 'k1'), { state: 'unknown' });
  eq(r.get(null, 'k1'), { state: 'unknown' });
});

test('the first done event stands (a late cancel does not replace the answer)', () => {
  const r = turnResults();
  r.finish('car', 'k1', DONE);
  r.finish('car', 'k1', { type: 'done', result: { intent: 'cancelled', response: '' } });
  eq(r.get('car', 'k1').done, DONE);
});

test('an old app sends no key: nothing is kept', () => {
  const r = turnResults();
  r.begin('car', '');
  r.finish('car', '', DONE);
  r.finish('car', undefined, DONE);
  eq(r.size(), 0);
});

test('a key longer than 80 characters is refused', () => {
  const r = turnResults();
  r.begin('car', 'x'.repeat(81));
  eq(r.size(), 0);
});

test('gone after the time it is kept', () => {
  let t = 1000;
  const r = turnResults({ ttlMs: 120_000, now: () => t });
  r.finish('car', 'k1', DONE);
  t += 119_000;
  eq(r.get('car', 'k1').state, 'done');
  t += 2_000;
  eq(r.get('car', 'k1').state, 'unknown');
});

test('at most max turns, the oldest go first', () => {
  const r = turnResults({ max: 3 });
  for (const k of ['a', 'b', 'c', 'd']) r.finish('car', k, DONE);
  eq(r.size(), 3);
  eq(r.get('car', 'a').state, 'unknown');
  eq(r.get('car', 'd').state, 'done');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

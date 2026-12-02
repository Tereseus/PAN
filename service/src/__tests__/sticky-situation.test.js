// The situation line opens the voice reader's prompt: kept the same between turns while the town
// stays the same, so the reader reuses its read (board 1178, car drive Dec 1).
// Usage: node service/src/__tests__/sticky-situation.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-sticky-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { stickySituation, townOf, _resetStickySituation } = await import('../router.js');

let failed = 0;
function test(name, fn) {
  try { _resetStickySituation(); fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); }
}

const A = 'Situation (background only, never read it out): his phone is at Elm Street 3, Riverton 570 01, Freedonia; the talk is about tyres.';
const B = 'Situation (background only, never read it out): his phone is at Oak Street 9, Riverton 570 01, Freedonia; the talk is about batteries.';
const C = 'Situation (background only, never read it out): his phone is at Pine Road 1, Hillside 551 33, Freedonia; the talk is about batteries.';
const OLD1 = 'Situation (background only, never read it out): his phone was at Elm Street 3, Riverton 570 01, Freedonia (37 min ago; no fix with this turn).';
const OLD2 = 'Situation (background only, never read it out): his phone was at Elm Street 3, Riverton 570 01, Freedonia (38 min ago; no fix with this turn).';

test('town read from the place', () => {
  assert.equal(townOf(A), 'riverton, freedonia');
  assert.equal(townOf(A), townOf(B));
  assert.notEqual(townOf(A), townOf(C));
  assert.equal(townOf('no place here'), '');
});

test('same town within 3 min: the first line is kept', () => {
  const t = 1_000_000;
  assert.equal(stickySituation(A, {}, { now: t }), A);
  assert.equal(stickySituation(B, {}, { now: t + 60_000 }), A);
  assert.equal(stickySituation(OLD1, {}, { now: t + 90_000 }), A);
});

test('a minute counter alone does not change the line', () => {
  const t = 2_000_000;
  assert.equal(stickySituation(OLD1, {}, { now: t }), OLD1);
  assert.equal(stickySituation(OLD2, {}, { now: t + 60_000 }), OLD1);
});

test('new town, 3 min gone, or asked: fresh line', () => {
  const t = 3_000_000;
  stickySituation(A, {}, { now: t });
  assert.equal(stickySituation(C, {}, { now: t + 10_000 }), C);
  assert.equal(stickySituation(B, {}, { now: t + 20_000 + 3 * 60_000 }), B);
  assert.equal(stickySituation(A, {}, { now: t + 3 * 60_000 + 30_000, renew: true }), A);
});

test('another org never gets this one', () => {
  stickySituation(A, { org_id: 'org_personal' }, { now: 1 });
  assert.equal(stickySituation(B, { org_id: 'org_other' }, { now: 2 }), B);
});

test('no line: nothing kept', () => {
  assert.equal(stickySituation('', {}, { now: 1 }), '');
  assert.equal(stickySituation(B, {}, { now: 2 }), B);
});

test('bench turns: always their own line, and they leave nothing behind', () => {
  stickySituation(A, {}, { now: 1 });
  assert.equal(stickySituation(B, { device_id: 'pixel-bench' }, { now: 2 }), B);
  assert.equal(stickySituation(B, {}, { now: 3 }), A);
});

test('the town reads the same from the place on its own line (Dec 2 wording)', () => {
  const own = 'Where he is now: Elm Street 3, Riverton 570 01, Freedonia.\nSituation (true right now; use it whenever his question depends on it, never recite it unprompted): dark now.';
  const old = "Where he is now: Elm Street 9, Riverton 570 01, Freedonia (his phone's last place, 40 min ago).\nSituation (true right now; use it whenever his question depends on it, never recite it unprompted): dark now.";
  assert.equal(townOf(own), townOf(A));
  assert.equal(townOf(old), townOf(A));
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

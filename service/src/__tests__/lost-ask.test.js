// Is he lost with the last answer, by meaning (lost-ask.js, report 119). Run with: node src/__tests__/lost-ask.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { lostFromScores, lostNow, firstTelling, LOST_BAR, LOST_CARRY_BAR, TELL_AGAIN_MS } from '../lost-ask.js';
import { againHow } from '../intuition/say-share.js';

test('lost only when it leads other by the bar; close or unreadable is not lost', () => {
  assert.equal(lostFromScores([{ cls: 'lost', s: 0.70 }, { cls: 'other', s: 0.60 }]), true);
  assert.equal(lostFromScores([{ cls: 'lost', s: 0.62 }, { cls: 'other', s: 0.60 }]), false);
  assert.equal(lostFromScores([{ cls: 'other', s: 0.70 }, { cls: 'lost', s: 0.50 }]), false);
  assert.equal(lostFromScores([{ cls: 'lost', s: 0.9 }]), false);
  assert.equal(lostFromScores(null), false);
  assert.ok(LOST_BAR > 0);
});

test('the labels: both classes in every language, no line in both', () => {
  const j = JSON.parse(readFileSync(new URL('../lost-labels.json', import.meta.url), 'utf8'));
  const seen = new Map();
  for (const [lang, by] of Object.entries(j.lines)) {
    assert.ok(by.lost?.length && by.other?.length, lang);
    for (const [c, ls] of Object.entries(by)) for (const t of ls) { assert.ok(!seen.has(t) || seen.get(t) === c, t); seen.set(t, c); }
  }
});

test('said again while lost: plainer words, never the same ones', () => {
  const last = { text: 'The first sentence is long enough.', spoken: 'The first sentence is long enough.' };
  assert.equal(againHow(last, {}, { sentences: 3 }).how, 'same');
  assert.equal(againHow(last, {}, { sentences: 3 }, { lost: true }).how, 'simpler');
});

test('carried from his last lines only while this line still leans lost (Dec 7)', () => {
  assert.equal(lostNow(0.10, false), true);                     // lost on its own
  assert.equal(lostNow(0.03, true), true);                      // still lost after a lost line
  assert.equal(lostNow(0.03, false), false);                    // leaning, but nothing before
  assert.equal(lostNow(-0.025, true), false);                   // a plain order after a lost line
  assert.equal(lostNow(null, true), false);                     // not read in time: not lost
  assert.ok(LOST_CARRY_BAR > 0 && LOST_CARRY_BAR < LOST_BAR);
});

test('a line read by two checks in one turn is told once, not once per check (Dec 10)', () => {
  const told = new Map();
  const t0 = 1_000_000;
  assert.equal(firstTelling('what was that about', t0, told), true);
  assert.equal(firstTelling('what was that about', t0 + 40, told), false);          // the second check, same turn
  assert.equal(firstTelling('show me the beach photo', t0 + 50, told), true);       // a different line is told
  assert.equal(firstTelling('what was that about', t0 + TELL_AGAIN_MS + 1, told), true);   // said again much later
  for (let i = 0; i < 300; i++) firstTelling(`made up line ${i}`, t0, told);
  assert.ok(told.size <= 201);
});

test('the labels: annoyed, corrected or ordered lines that still followed are other (Dec 10)', () => {
  const j = JSON.parse(readFileSync(new URL('../lost-labels.json', import.meta.url), 'utf8'));
  const other = new Set(Object.values(j.lines).flatMap((by) => by.other));
  for (const t of ['come on, you could have just looked that up online', 'no, I meant the other recipe, the one with lentils', 'what\'s showing on my screen right now']) assert.ok(other.has(t), t);
});

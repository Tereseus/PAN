// Is he lost with the last answer, by meaning (lost-ask.js, report 119). Run with: node src/__tests__/lost-ask.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { lostFromScores, LOST_BAR } from '../lost-ask.js';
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

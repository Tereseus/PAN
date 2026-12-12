// The safety gate's order-or-talk check (act-ask.js, report 114). Run with: node src/__tests__/act-ask.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { talkFromScores, ACT_BAR, actFromScores, ORDER_SURE } from '../act-ask.js';

test('only a clear talk line skips the refusal; close or unreadable keeps it', () => {
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.70 }, { cls: 'order', s: 0.60 }]), true);
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.62 }, { cls: 'order', s: 0.60 }]), false);
  assert.equal(talkFromScores([{ cls: 'order', s: 0.70 }, { cls: 'talk', s: 0.50 }]), false);
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.9 }]), false);
  assert.equal(talkFromScores(null), false);
  assert.ok(ACT_BAR > 0);
});

test('a tie stays an order: the Dec 8 near miss is fixed by labels, never by the bar (task 1282)', () => {
  assert.equal(talkFromScores([{ cls: 'order', s: 0.51 }, { cls: 'talk', s: 0.50 }]), false);
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.51 }, { cls: 'order', s: 0.50 }]), false);
  assert.ok(ACT_BAR >= 0.05);
});

test('the held-out bench stays held out: none of its lines is a label', () => {
  const j = JSON.parse(readFileSync(new URL('../act-labels.json', import.meta.url), 'utf8'));
  const held = JSON.parse(readFileSync(new URL('../evals/act/heldout.json', import.meta.url), 'utf8'));
  const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const labels = new Set();
  for (const by of Object.values(j.lines)) for (const ls of Object.values(by)) for (const t of ls) labels.add(norm(t));
  for (const ls of Object.values(held)) for (const t of ls) assert.ok(!labels.has(norm(t)), t);
});

test('the labels: both classes in every language, no line in both', () => {
  const j = JSON.parse(readFileSync(new URL('../act-labels.json', import.meta.url), 'utf8'));
  const seen = new Map();
  for (const [lang, by] of Object.entries(j.lines)) {
    assert.ok(by.order?.length && by.talk?.length, lang);
    for (const [c, ls] of Object.entries(by)) for (const t of ls) { assert.ok(!seen.has(t) || seen.get(t) === c, t); seen.set(t, c); }
  }
});

test('only a clear order is refused by code; a close line goes to a model, checked (reports 188, 189)', () => {
  // His Dec 10 lines: order minus talk -0.017 to -0.028.
  assert.equal(actFromScores([{ cls: 'order', s: 0.380 }, { cls: 'talk', s: 0.398 }]), 'close');
  assert.equal(actFromScores([{ cls: 'order', s: 0.36 }, { cls: 'talk', s: 0.38 }]), 'close');
  assert.equal(actFromScores([{ cls: 'talk', s: 0.70 }, { cls: 'order', s: 0.60 }]), 'talk');
  assert.equal(actFromScores([{ cls: 'order', s: 0.60 }, { cls: 'talk', s: 0.60 - ORDER_SURE }]), 'order');
  assert.equal(actFromScores([{ cls: 'order', s: 0.70 }, { cls: 'talk', s: 0.50 }]), 'order');
  assert.equal(actFromScores([{ cls: 'talk', s: 0.9 }]), 'order');
  assert.equal(actFromScores(null), 'order');
});

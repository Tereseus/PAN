// The safety gate's order-or-talk check (act-ask.js, report 114). Run with: node src/__tests__/act-ask.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { talkFromScores, ACT_BAR } from '../act-ask.js';

test('only a clear talk line skips the refusal; close or unreadable keeps it', () => {
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.70 }, { cls: 'order', s: 0.60 }]), true);
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.62 }, { cls: 'order', s: 0.60 }]), false);
  assert.equal(talkFromScores([{ cls: 'order', s: 0.70 }, { cls: 'talk', s: 0.50 }]), false);
  assert.equal(talkFromScores([{ cls: 'talk', s: 0.9 }]), false);
  assert.equal(talkFromScores(null), false);
  assert.ok(ACT_BAR > 0);
});

test('the labels: both classes in every language, no line in both', () => {
  const j = JSON.parse(readFileSync(new URL('../act-labels.json', import.meta.url), 'utf8'));
  const seen = new Map();
  for (const [lang, by] of Object.entries(j.lines)) {
    assert.ok(by.order?.length && by.talk?.length, lang);
    for (const [c, ls] of Object.entries(by)) for (const t of ls) { assert.ok(!seen.has(t) || seen.get(t) === c, t); seen.set(t, c); }
  }
});

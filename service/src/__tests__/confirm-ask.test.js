// Yes, no or something else after a read-back (confirm-ask.js, board 1296). Run with: node src/__tests__/confirm-ask.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { confirmFromScores } from '../confirm-ask.js';

test('the leading class wins by the bar; close or missing is other', () => {
  assert.equal(confirmFromScores([{ cls: 'yes', s: 0.8 }, { cls: 'no', s: 0.6 }, { cls: 'other', s: 0.5 }]), 'yes');
  assert.equal(confirmFromScores([{ cls: 'no', s: 0.8 }, { cls: 'yes', s: 0.6 }, { cls: 'other', s: 0.5 }]), 'no');
  assert.equal(confirmFromScores([{ cls: 'yes', s: 0.700 }, { cls: 'other', s: 0.698 }]), 'other');
  assert.equal(confirmFromScores([]), 'other');
  assert.equal(confirmFromScores(null), 'other');
  // A yes by a thin lead is not a yes (report 221): a no by the same lead still is a no.
  assert.equal(confirmFromScores([{ cls: 'yes', s: 0.62 }, { cls: 'no', s: 0.58 }, { cls: 'other', s: 0.56 }]), 'other');
  assert.equal(confirmFromScores([{ cls: 'no', s: 0.62 }, { cls: 'yes', s: 0.58 }, { cls: 'other', s: 0.56 }]), 'no');
  assert.equal(confirmFromScores([{ cls: 'yes', s: 0.70 }, { cls: 'no', s: 0.63 }]), 'yes');
});

test('the labels: all three classes in English, no line in two classes', () => {
  const j = JSON.parse(readFileSync(new URL('../confirm-labels.json', import.meta.url), 'utf8'));
  assert.ok(j.lines.en.yes.length && j.lines.en.no.length && j.lines.en.other.length);
  const seen = new Map();
  for (const by of Object.values(j.lines)) for (const [c, ls] of Object.entries(by)) for (const t of ls) { assert.ok(!seen.has(t) || seen.get(t) === c, t); seen.set(t, c); }
});

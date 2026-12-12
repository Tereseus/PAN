// whole-line.js: which short lines are read for "the opening of a line" at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readsWhole } from '../whole-line.js';

test('a heard question is asked, not begun (Dec 10)', () => {
  assert.equal(readsWhole({ words: 5, text: 'So how much is that total?' }), false);
  assert.equal(readsWhole({ words: 5, text: 'I said, "What is up?"' }), false);
  assert.equal(readsWhole({ words: 4, text: 'So what I wanted' }), true);
  assert.equal(readsWhole({ words: 4 }), true);
  assert.equal(readsWhole({ words: 1, text: 'So' }), false);
  assert.equal(readsWhole({ words: 4, named: true, text: 'Pan, so what I' }), false);
});

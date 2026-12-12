// Board 1261: ΠAN keeps talking only when the line over it is clearly not for it. node service/src/__tests__/over-ask.test.js
import assert from 'node:assert/strict';
import { forPanFromScores, OVER_LEAD } from '../over-ask.js';
assert.equal(forPanFromScores([{ cls: 'pan', s: 0.8 }, { cls: 'other', s: 0.6 }]), true);
assert.equal(forPanFromScores([{ cls: 'pan', s: 0.6 }, { cls: 'other', s: 0.8 }]), false, 'the TV: keeps talking');
assert.equal(forPanFromScores([{ cls: 'pan', s: 0.7 }, { cls: 'other', s: 0.7 - OVER_LEAD / 2 }]), false, 'a hair ahead is not enough to stop');
assert.equal(forPanFromScores([]), true, 'cannot tell: stops, as today');
console.log('over-ask ok');

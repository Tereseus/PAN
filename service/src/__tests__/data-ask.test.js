// Board 1314: a live-data line that wants more than today goes to the world road (data-ask.js).
// Standalone: node service/src/__tests__/data-ask.test.js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beyondFromScores, BEYOND_LEAD } from '../data-ask.js';
assert.equal(beyondFromScores([{ cls: 'now', s: 0.70 }, { cls: 'beyond', s: 0.80 }]), true, 'clearly beyond');
assert.equal(beyondFromScores([{ cls: 'now', s: 0.70 }, { cls: 'beyond', s: 0.71 }]), false, 'a hair ahead stays on today\'s data');
assert.equal(beyondFromScores([{ cls: 'now', s: 0.80 }, { cls: 'beyond', s: 0.60 }]), false, 'today');
assert.equal(beyondFromScores([]), false, 'no scores');
assert.equal(BEYOND_LEAD, 0.02);
const labels = JSON.parse(readFileSync(new URL('../data-labels.json', import.meta.url), 'utf8'));
for (const lang of ['en', 'el', 'ja']) for (const c of ['now', 'beyond']) assert.ok(labels.lines[lang][c].length >= 6, `${lang} ${c}`);
console.log('data-ask ok');

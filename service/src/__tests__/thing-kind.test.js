// The shelf skips things that are ordinary words (thing-kind.js, Dec 8). Standalone: node service/src/__tests__/thing-kind.test.js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { thingText, wordFromScores, WORD_BAR } from '../thing-kind.js';
assert.equal(thingText('Dec', ['December'], 'A month in the year'), 'Dec (also December): A month in the year');
assert.equal(thingText('Mint', [], 'The operating system'), 'Mint: The operating system');
assert.equal(wordFromScores([{ cls: 'name', s: 0.5 }, { cls: 'word', s: 0.7 }]), true);
assert.equal(wordFromScores([{ cls: 'name', s: 0.5 }, { cls: 'word', s: 0.5 + WORD_BAR - 0.01 }]), false, 'a person at 0.112 stays a name');
assert.equal(wordFromScores([]), false);
const l = JSON.parse(readFileSync(new URL('../thing-labels.json', import.meta.url), 'utf8'));
assert.ok(l.lines.en.name.length >= 15 && l.lines.en.word.length >= 15);
console.log('thing-kind ok');

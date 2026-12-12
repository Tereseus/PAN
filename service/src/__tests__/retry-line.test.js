// "Try again" after a line that got no answer asks that line again (retry-line.js).
// Usage: node service/src/__tests__/retry-line.test.js
import assert from 'node:assert/strict';
import { isRetry, noteTurnEnd, retryLine } from '../retry-line.js';

for (const s of ['Try again.', 'try that again', 'I mean can\'t read that last question I said.', 'answer my question', 'You didn\'t answer.', 'okay, again']) assert.equal(isRetry(s), true, s);
for (const s of ['try again tomorrow at the gym', 'what is the question', 'again and again the dog barks', 'I\'m here']) assert.equal(isRetry(s), false, s);

noteTurnEnd('car', { text: 'Why did it take seventy years?', answered: false, lostLine: true });
noteTurnEnd('car', { text: 'as we', answered: false, lostLine: false });   // dropped as noise: keeps the question
assert.equal(retryLine('car', 'Try again.'), 'Why did it take seventy years?');
assert.equal(retryLine('car', 'Try again.'), null, 'used once');

noteTurnEnd('car', { text: 'Lost one', answered: false, lostLine: true });
noteTurnEnd('car', { text: 'Next question', answered: true });
assert.equal(retryLine('car', 'try again'), null, 'an answer since clears it');

noteTurnEnd('car', { text: 'Old', answered: false, lostLine: true });
assert.equal(retryLine('car', 'try again', Date.now() + 200_000), null, 'too old');
console.log('retry-line: all passed');

// "One moment" on a slow road, only on a line clearly for ΠAN (one-moment.js, board 1151). Made-up lines.
// Usage: node service/src/__tests__/one-moment.test.js
import assert from 'assert/strict';
import { momentLine } from '../one-moment.js';

assert.ok(momentLine('world', { text: 'Pan, why is the sea salty?' }), 'named, the bigger model');
assert.ok(momentLine('think', { text: 'why is the sea salty', pPan: 0.98 }), 'sure it is for PAN');
assert.ok(momentLine('world', { text: 'why is the sea salty', addressedNow: true }), 'the assistant button');
assert.equal(momentLine('world', { text: 'why is the sea salty', pPan: 0.7 }), null, 'not clearly for PAN');
assert.equal(momentLine('world', { text: 'why is the sea salty' }), null, 'no odds, no name');
assert.equal(momentLine('reader', { text: 'Pan, how are you' }), null, 'the quick road');
assert.equal(momentLine('world', { text: 'Pan, why is the sea salty?', said: true }), null, 'once a turn');
assert.equal(momentLine('world', { text: 'Pan, why is the sea salty?', lang: 'el' }), null, 'another language');
assert.ok(!/[-–—]/.test(momentLine('world', { text: 'Pan, why?' })), 'no dashes');
console.log('one-moment: all passed');

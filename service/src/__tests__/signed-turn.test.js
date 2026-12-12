// Dec 9 (economy test): an answered line keeps the phone's turn key and words, so it can count as
// signed for the data dividend. node service/src/__tests__/signed-turn.test.js
import assert from 'node:assert/strict';
import { eventItemHash, itemHash } from '../device-proof.js';
const stored = { text: 'I drink two cups of coffee', device_id: 'pixel-6-pro', context: { turn_key: 'k1', device_id: 'pixel-6-pro' } };
assert.equal(eventItemHash(stored), itemHash('turn', 'k1', 'I drink two cups of coffee'));
const heardAgain = { text: 'I drink two cups of coffee.', context: { turn_key: 'k2', device_id: 'p', phone_text: 'i drink two cups of coffee' } };
assert.equal(eventItemHash(heardAgain), itemHash('turn', 'k2', 'i drink two cups of coffee'), 'the phone\'s own words when the hub heard it again');
assert.equal(eventItemHash({ text: 'x' }), null, 'no key: not signable');
console.log('signed-turn ok');

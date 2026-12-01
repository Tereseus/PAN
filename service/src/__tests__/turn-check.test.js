// Every real turn flags itself when it went wrong (board 1185). Made-up lines of the kinds seen on the Dec 1 car drive.
// Usage: node service/src/__tests__/turn-check.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-turncheck-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { flagsFor } = await import('../turn-check.js');
const names = (f) => f.map((x) => x.flag).sort().join(',');

let failed = 0;
function test(name, fn) { try { fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

test('empty replies', () => {
  for (const r of ["I'm sorry.", 'Maybe.', "That's a problem."])
    assert.equal(names(flagsFor({ heard: 'Your answers are slow today and not much use.', result: { intent: 'query', response: r } })), 'empty_reply', r);
});

test('a real answer is not flagged', () => {
  assert.equal(flagsFor({ heard: 'How much is a new bike chain?', result: { intent: 'query', response: 'Usually 15 to 40 euros. What bike is it?' }, firstMs: 2400 }).length, 0);
});

test('silence on a question or on his name', () => {
  assert.equal(names(flagsFor({ heard: 'Are you sure the new shelves will fit in the hall?', result: { intent: 'ambient', response: '', reason: 'not_addressed' } })), 'no_reply');
  assert.equal(flagsFor({ heard: 'pan what time is it', result: { intent: 'ambient', response: '', reason: 'pan_echo' } }).length, 0);
  assert.equal(flagsFor({ heard: 'I mean, that is fine, I do not care.', result: { intent: 'ambient', response: '', reason: 'not_addressed' } }).length, 0);
});

test('slow first words', () => {
  assert.equal(names(flagsFor({ heard: 'what will it be like outside later', result: { response: 'About 9 degrees.' }, firstMs: 18084 })), 'slow');
});

test('mute missed, mute done', () => {
  assert.equal(names(flagsFor({ heard: 'pay and meet yourself', result: { intent: 'ambient', response: '', reason: 'not_addressed' } })), 'mute_missed');
  assert.equal(flagsFor({ heard: 'Pan, mute yourself.', result: { intent: 'mute', response: 'Muted.', mute: true } }).length, 0);
});

test('GPS excuse only while a place is known', () => {
  const r = { intent: 'query', response: "I can't tell you without your GPS." };
  assert.equal(names(flagsFor({ heard: 'Will it be cold on Friday?', result: r, placeKnown: true })), 'gps_excuse');
  assert.equal(flagsFor({ heard: 'Will it be cold on Friday?', result: r, placeKnown: false }).length, 0);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

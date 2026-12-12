// Every real turn flags itself when it went wrong (board 1185). Made-up lines of the kinds seen on the Dec 1 car drive.
// Usage: node service/src/__tests__/turn-check.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-turncheck-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
const { flagsFor, silenceToFlag, shadowSilence, checkTurn, useShadow, useLiveRead } = await import('../turn-check.js');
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
  // A camera turn answers from the photo: not silence (Dec 5).
  assert.equal(names(flagsFor({ heard: 'Okay, what is this in front of me?', result: { intent: 'query', response: '', camera: true } })), '');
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

test('silence by meaning: the shadow p_pan, not the question shape (board 1334)', () => {
  const quiet = { intent: 'ambient', response: '', reason: 'not_addressed' };
  // with the shadow reading turns, a question to someone else is not flagged at once
  assert.equal(flagsFor({ heard: 'What do you want for dinner?', result: quiet, byMeaning: true }).length, 0);
  assert.equal(names(flagsFor({ heard: 'What do you want for dinner?', result: quiet })), 'no_reply');
  assert.equal(silenceToFlag({ device: 'd' }, 0.95), true);
  assert.equal(silenceToFlag({ device: 'd' }, 0.7), false);
  assert.equal(silenceToFlag(null, 0.99), false);
  useShadow(() => true);
  checkTurn({ turn: 't-quiet', device: 'd', heard: 'Pan, what time is it in Tokyo?', result: quiet });
  const row = shadowSilence('t-quiet', 0.97);
  assert.equal(row?.flag, 'no_reply'); assert.equal(row?.by, 'meaning');
  assert.equal(shadowSilence('t-quiet', 0.97), null, 'flagged once');
  checkTurn({ turn: 't-echo', device: 'd', heard: 'the alarm is set', result: { intent: 'ambient', response: '', reason: 'own_echo' } });
  assert.equal(shadowSilence('t-echo', 0.99), null, 'rightly quiet');
  useShadow(null);
});

test('no flag where silence was right: a backchannel, a line kept for the rest of his thought (board 1334)', () => {
  useShadow(() => true);
  checkTurn({ turn: 't-ack', device: 'd', heard: 'Nice.', result: { intent: 'ambient', response: '', reason: 'backchannel' } });
  assert.equal(shadowSilence('t-ack', 0.96), null, 'a one word acknowledgement');
  checkTurn({ turn: 't-hold', device: 'd', heard: 'Can you look at the photos I took of the', result: { intent: 'ambient', response: '', reason: 'still_talking' } });
  assert.equal(shadowSilence('t-hold', 0.95), null, 'kept, answered with the rest');
  checkTurn({ turn: 't-frag', device: 'd', heard: 'What was the name of the', result: { intent: 'ambient', response: '', reason: 'fragment_wait' } });
  assert.equal(shadowSilence('t-frag', 0.93), null, 'waiting for the rest of the line');
  useShadow(null);
  // with the shadow off, the question shape does not flag them either
  assert.equal(flagsFor({ heard: 'Is that right?', result: { intent: 'ambient', response: '', reason: 'still_talking' } }).length, 0);
  assert.equal(flagsFor({ heard: 'Pan, okay.', result: { intent: 'ambient', response: '', reason: 'backchannel' } }).length, 0);
});

test('a quiet turn gets a quick read at once, a rightly quiet one does not (board 1334, log only)', () => {
  const read = [];
  useShadow(() => true); useLiveRead((turn, reason) => read.push([turn, reason]));
  checkTurn({ turn: 't-live', device: 'd', heard: 'Pan, how far is the airport?', result: { intent: 'ambient', response: '', reason: 'low_odds' } });
  checkTurn({ turn: 't-live-echo', device: 'd', heard: 'the alarm is set', result: { intent: 'ambient', response: '', reason: 'own_echo' } });
  checkTurn({ turn: 't-live-said', device: 'd', heard: 'Pan, what time is it?', result: { intent: 'query', response: 'It is three.' } });
  assert.deepEqual(read, [['t-live', 'low_odds']]);
  useShadow(null); useLiveRead(null);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

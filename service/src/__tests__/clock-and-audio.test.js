// The time somewhere said by code (tools.js plainClockAnswer) and every turn's sound kept
// (turn-audio.js), the owner Nov 28.
// Usage: node service/src/__tests__/clock-and-audio.test.js
import { mkdtempSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-clockaudio-'));
process.env.PAN_DEV = '1';
const { plainClockAnswer } = await import('../tools.js');
const { keepTurnAudio } = await import('../turn-audio.js');

const NY = '\nCLOCK: in New York it is Saturday, 11:10 AM right now (America/New_York).\n';
const says = 'In New York it is Saturday, 11:10 AM.';
for (const q of ['Hey Pan, what time is it in New York?', 'what time is it in new york', "what's the time in New York right now", 'Pan what time is it in New York']) {
  assert.equal(plainClockAnswer(q, NY), says, q);
}
for (const q of ['What time is it in New York and what is the weather', 'what time does the shop in town close', 'what time is it in New York when I land in Tokyo']) {
  assert.equal(plainClockAnswer(q, NY), '', q);
}
assert.equal(plainClockAnswer('what time is it in New York', ''), '', 'no clock line, no answer');
assert.equal(plainClockAnswer('what time is it in New York', NY + NY.replace('New York', 'Tokyo')), '', 'two places, the model says it');

const dir = mkdtempSync(join(tmpdir(), 'pan-turnaudio-'));
const pcm = Buffer.alloc(16000 * 2);   // one second of silence
const p = keepTurnAudio({ turnId: 'abc123', audio: pcm.toString('base64'), device: 'pixel', phoneText: 'hi', hubText: 'Hi.', likeness: 0.512, dir });
assert.ok(p, 'kept');
assert.equal(keepTurnAudio({ turnId: 'tiny', audio: Buffer.alloc(100).toString('base64'), dir }), null, 'under 0.1 s is not kept');
await new Promise((r) => setTimeout(r, 300));
assert.equal(statSync(p.wav).size, 44 + pcm.length);
const row = JSON.parse(readFileSync(p.index, 'utf8').trim());
assert.equal(row.turn, 'abc123');
assert.equal(row.ms, 1000);
assert.equal(row.likeness, 0.51);
assert.equal(row.hub, 'Hi.');
console.log('clock-and-audio: all ok');
process.exit(0);

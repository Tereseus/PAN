// Board 1325: his mood by meaning. Fault reports said plainly are calm, so a talk of them is not
// Frustrated; a line that reads annoyed by meaning is. No embedder here: moodOf is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHim, resetReader } from '../intuition/reader.js';
import { moodFromScores, MOOD_LEAD } from '../intuition/mood-meaning.js';

const now = Date.UTC(2026, 11, 7, 18, 0, 0);
const lines = (texts) => texts.map((text, i) => ({ text, at: now - (texts.length - i) * 30_000, channel: 'voice' }));

test('a run of plain fault reports is not read as frustrated', () => {
  resetReader();
  const said = ['The timer did not go off, why does it keep failing?', 'It is broken again, the relay is not working.', 'Fix the Slack messages, they stopped.'];
  const r = readHim({ now, hour: 13, lines: lines(said), lastInputAt: now - 30_000, moodOf: () => ({ label: 'calm', lead: 0 }) });
  assert.notEqual(r.mood, 'frustrated');
});

test('a line that means annoyance is read as frustrated', () => {
  resetReader();
  const r = readHim({ now, hour: 13, lines: lines(['I am so fed up with this, it broke again.']), lastInputAt: now - 30_000,
    moodOf: () => ({ label: 'frustrated', lead: 0.2 }) });
  assert.equal(r.mood, 'frustrated');
});

test('a line not read yet counts for nothing', () => {
  resetReader();
  const r = readHim({ now, hour: 13, lines: lines(['why does this keep failing, it is broken']), lastInputAt: now - 30_000, moodOf: () => null });
  assert.notEqual(r.mood, 'frustrated');
});

test('the mood leads calm by the bar, else calm', () => {
  assert.deepEqual(moodFromScores([{ cls: 'frustrated', s: 0.6 }, { cls: 'calm', s: 0.6 - MOOD_LEAD / 2 }]), { label: 'calm', lead: 0 });
  assert.equal(moodFromScores([{ cls: 'frustrated', s: 0.7 }, { cls: 'calm', s: 0.6 }]).label, 'frustrated');
  assert.equal(moodFromScores([{ cls: 'calm', s: 0.7 }, { cls: 'upset', s: 0.6 }]).label, 'calm');
});

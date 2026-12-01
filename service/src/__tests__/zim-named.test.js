import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missesNamed } from '../library/zim.js';

const tallest = [
  'The superlative, tallest mountain is often used when what is meant is highest mountain.',
  'On Earth, measured this way, Mauna Kea is the tallest mountain on Earth.',
];

test('notes that never name the place he named are about something else (board 1177)', () => {
  assert.equal(missesNamed('Pan, what is the tallest mountain in Peru?', tallest), true);
  assert.equal(missesNamed('Pan, what is the tallest mountain in Japan?', tallest), true);
  assert.equal(missesNamed('Hey Pan, what is the tallest mountain in Peru?', ['Huascarán is the highest mountain in Peru.']), false);
  assert.equal(missesNamed('Pan, who painted the Mona Lisa?', ['The Mona Lisa is a portrait by Leonardo da Vinci.']), false);
  assert.equal(missesNamed("Pan, what is Portugal's capital?", ['Lisbon is the capital of Portugal.']), false);
});

test('nothing named: the notes are kept', () => {
  assert.equal(missesNamed('Pan, how far away is the moon?', ['The Moon is 384,400 km from Earth.']), false);
  assert.equal(missesNamed('what is the tallest mountain', tallest), false);
});

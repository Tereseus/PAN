import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskNames, unmaskNames, unmaskStream, townsOf, recentSwaps, _resetMask } from '../mask.js';

// Made-up people and places only.
const items = [
  { value: 'Maria Lopez', kind: 'person' }, { value: 'Springfield', kind: 'town' },
  { value: 'Maria', kind: 'person' }, { value: 'Lopez', kind: 'person' }, { value: 'Kofi', kind: 'person' },
].sort((a, b) => b.value.length - a.value.length);

test('his people and towns become the same stand-ins every time, and come back', () => {
  _resetMask();
  const a = maskNames('Should I tell Maria Lopez about the move to Springfield? kofi thinks so.', { items });
  assert.equal(a.text, 'Should I tell Person A about the move to Town A? Person B thinks so.');
  assert.equal(a.swapped, 3);
  const b = maskNames('What did Kofi say about Springfield again?', { items });
  assert.equal(b.text, 'What did Person B say about Town A again?', 'same value, same stand-in');
  assert.equal(unmaskNames('Tell Person A first, then Person B. Town A is a good move.'), 'Tell Maria Lopez first, then Kofi. Springfield is a good move.');
  assert.equal(unmaskNames('Person Q is someone the model made up.'), 'Person Q is someone the model made up.');
  assert.deepEqual(recentSwaps().map((s) => s.value).sort(), ['Kofi', 'Kofi', 'Maria Lopez', 'Springfield', 'Springfield']);
});

test('only whole words are swapped', () => {
  _resetMask();
  assert.equal(maskNames('Kofiland and Mariachi bands', { items }).text, 'Kofiland and Mariachi bands');
  assert.equal(maskNames('no names here', { items }).swapped, 0);
});

test('a stand-in split across streamed pieces is put back whole', async () => {
  _resetMask();
  maskNames('Maria and Springfield', { items });
  async function* pieces() { for (const p of ['Ask Per', 'son', ' A', ' before you drive to To', 'wn A', '. Pretty', ' town.']) yield p; }
  let out = '';
  for await (const p of unmaskStream(pieces())) { assert.ok(!/Person A|Town A/.test(p), p); out += p; }
  assert.equal(out, 'Ask Maria before you drive to Springfield. Pretty town.');
});

test('towns from a phone address', () => {
  assert.deepEqual(townsOf('12 Oak Street, 54321 Springfield, Shelby County, Freedonia'), ['Springfield', 'Shelby County', 'Freedonia']);
  assert.deepEqual(townsOf(''), []);
});

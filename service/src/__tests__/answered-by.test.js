import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteAnswerer, answererOf } from '../answered-by.js';

test('who answered: the hub unless noted, the last note wins', () => {
  assert.deepEqual(answererOf('t1'), { by: 'hub', model: '', scrubbed: false });
  noteAnswerer('t1', 'smart', 'anthropic:claude-sonnet-5-5', true);
  assert.deepEqual(answererOf('t1'), { by: 'smart', model: 'anthropic:claude-sonnet-5-5', scrubbed: true });
  noteAnswerer('t1', 'hub', 'ollama:x');
  assert.equal(answererOf('t1').by, 'hub');
  noteAnswerer('', 'smart');
  assert.equal(answererOf('').by, 'hub');
});

test('which turns are kept as answered, one rule for both stores (board 1244)', async () => {
  const { keptAsAnswered } = await import('../answered-by.js');
  assert.equal(keptAsAnswered({ intent: 'query', response: 'It is 42.' }), true);
  assert.equal(keptAsAnswered({ intent: 'query', response: '', camera: true }), true);
  assert.equal(keptAsAnswered({ intent: 'query', response: '[AMBIENT]' }), false);
  assert.equal(keptAsAnswered({ intent: 'ambient', response: 'hi' }), false);
  assert.equal(keptAsAnswered({ intent: 'cancelled', response: 'hi' }), false);
  assert.equal(keptAsAnswered({ intent: 'query', response: '  ' }), false);
});

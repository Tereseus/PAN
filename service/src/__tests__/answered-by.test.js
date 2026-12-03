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

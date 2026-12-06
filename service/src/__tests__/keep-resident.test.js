// The voice reader kept in RAM (keep-resident.js, board 1255).  Usage: node --test service/src/__tests__/keep-resident.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { residentMinMB, residentScript } from '../keep-resident.js';

test('the minimum is the model file plus room for its buffers', () => {
  assert.equal(residentMinMB(1200 * 1048576), 1800);
  assert.equal(residentMinMB(1200 * 1048576 + 1), 1801);
  assert.equal(residentMinMB(0), 0);
  assert.equal(residentMinMB(undefined), 0);
});

test('the script sets a hard minimum (flags 9) on whatever listens on the port', () => {
  const s = residentScript(7786, 1800);
  assert.match(s, /-LocalPort 7786 /);
  assert.match(s, /\[uint64\]1800 \* 1MB/);
  assert.match(s, /, 0x9\)/);
  assert.match(s, /\[uint64\]8192 \* 1MB/);
  // never a maximum below the minimum
  assert.match(residentScript(7786, 9000), /\[uint64\]9256 \* 1MB/);
});

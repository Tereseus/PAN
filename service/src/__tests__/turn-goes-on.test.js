// node --test service/src/__tests__/turn-goes-on.test.js
// A turn where ΠAN said "still on it" stays open for its tools until the background answer comes
// (report 221, 2026-12-12). Made-up turn ids, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantSearch, turnRecord, turnEffects, turnGoesOn, turnOver, turnOfKey } from '../memory-tool.js';

test('a plain turn closes with its reply', () => {
  const key = grantSearch(Date.now(), 60_000, turnRecord({ turn_id: 't-plain', device_id: 'phone-x' }, 'hello'));
  turnEffects({ type: 'done', result: {} }, 't-plain');
  assert.equal(turnOfKey(key).closed, true);
});

test('a turn that goes on in the background stays open until its answer comes', () => {
  const key = grantSearch(Date.now(), 60_000, turnRecord({ turn_id: 't-later', device_id: 'phone-x' }, 'type it in the chat'));
  turnGoesOn('t-later');
  turnEffects({ type: 'done', result: {} }, 't-later');
  assert.equal(turnOfKey(key).closed, false);
  turnOver('t-later');
  assert.equal(turnOfKey(key).closed, true);
});

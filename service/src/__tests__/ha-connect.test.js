// Connect Home Assistant and the plug watcher (board 1278). Run with: node src/__tests__/ha-connect.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFlow, isHaManifest, findHa } from '../ha-connect.js';
import { dueActions, RETRY_MS, TELL_MS } from '../ha-watch.js';

test('what each answer of the sign in means', () => {
  assert.deepEqual(readFlow({ type: 'create_entry', result: 'abc' }), { code: 'abc' });
  assert.equal(readFlow({ type: 'form', flow_id: 'f', step_id: 'init', errors: { base: 'invalid_auth' } }).error, 'That name or password is not right.');
  assert.deepEqual(readFlow({ type: 'form', flow_id: 'f', step_id: 'mfa', errors: {} }), { flow_id: 'f', need: 'code' });
  assert.deepEqual(readFlow({ type: 'form', flow_id: 'f', step_id: 'init', errors: {} }), { flow_id: 'f', need: 'login' });
  assert.match(readFlow({ type: 'abort', reason: 'x' }).error, /stopped/);
  assert.ok(readFlow(null).error);
});

test('Home Assistant is found by its own manifest, the first place that answers', async () => {
  assert.equal(isHaManifest({ name: 'Home Assistant' }), true);
  assert.equal(isHaManifest({ name: 'Something else' }), false);
  const seen = [];
  const fetchFn = async (u) => { seen.push(u); if (u.startsWith('http://b')) return { ok: true, json: async () => ({ name: 'Home Assistant' }) }; throw new Error('no'); };
  assert.equal(await findHa({ places: ['http://a', 'http://b/', 'http://c'], fetchFn }), 'http://b');
  assert.ok(!seen.some((u) => u.startsWith('http://c')));
});

test('a missing plug: reconnect after 5 min, tell once after 20, nothing before', () => {
  const t0 = 1_000_000;
  const list = new Map([['switch.theater', { name: 'Theater', since: t0, retried: false, told: false }]]);
  assert.deepEqual(dueActions(list, t0 + RETRY_MS - 1), []);
  assert.equal(dueActions(list, t0 + RETRY_MS)[0].act, 'retry');
  list.get('switch.theater').retried = true;
  assert.deepEqual(dueActions(list, t0 + TELL_MS - 1), []);
  assert.equal(dueActions(list, t0 + TELL_MS)[0].act, 'tell');
  list.get('switch.theater').told = true;
  assert.deepEqual(dueActions(list, t0 + TELL_MS * 3), []);
});

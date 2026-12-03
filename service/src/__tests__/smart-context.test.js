// smart-context.js pure parts: the blocks in a fixed order, and only the sheet and the place unless
// nothing is scrubbed. No memory hits (replay Dec 3).
import assert from 'node:assert/strict';
import { assembleContext, CONTEXT_LIMITS } from '../smart-context.js';

const parts = { who: 'His name is Sam.', sheet: 'Topic: a bike', project: 'Bike shop: opens in May', place: 'Where he is now: a town.' };
const open = assembleContext({ ...parts, level: 'off' });
assert.ok(open.indexOf('About him') < open.indexOf('This talk so far') && open.indexOf('This talk so far') < open.indexOf('His project notes')
  && open.indexOf('His project notes') < open.indexOf('Where he is now'));
assert.ok(!open.includes('memory'));
for (const level of ['full', 'names']) {
  const shut = assembleContext({ ...parts, level });
  assert.ok(!shut.includes('About him') && !shut.includes('project notes'));
  assert.ok(shut.includes('Topic: a bike') && shut.includes('Where he is now'));
}
assert.equal(assembleContext({ level: 'off' }), '');
const long = assembleContext({ project: 'x'.repeat(9000), level: 'off' });
assert.ok(long.length < CONTEXT_LIMITS.project + 200);
console.log('smart-context ok');

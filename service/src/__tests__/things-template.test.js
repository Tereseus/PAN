// The notes writer's cleaner drops the prompt's own field descriptions written back as values
// (Gemma r4, notes bench Dec 1: "needs: parts, tools or materials it needs"). Fresh database,
// no model, made-up thing.
// Usage: node --test service/src/__tests__/things-template.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-things-'));
process.env.PAN_DEV = '1';
const { cleanThing } = await import('../memory/things.js');

test('template text is dropped, real values stay', () => {
  const o = cleanThing(JSON.stringify({
    name: 'Lantern Rig', what: 'a lighting build for the shed', kind: 'project',
    needs: ['parts, tools or materials it needs', 'brass hinges'],
    next: [{ what: 'What is still open', on: 'who or what it waits on' }, { what: 'order glass', on: 'the supplier' }],
    facts: { 'a detail': 'its value', bulbs: 'three' },
    where: 'place, site or room',
  }), 'Lantern Rig', '');
  assert.deepEqual(o.needs, ['brass hinges']);
  assert.deepEqual(o.next, [{ what: 'order glass', on: 'the supplier' }]);
  assert.deepEqual(o.facts, { bulbs: 'three' });
  assert.equal(o.where, undefined);
});

test('a field left with nothing but template text goes', () => {
  const o = cleanThing(JSON.stringify({ name: 'Lantern Rig', what: 'a lighting build', needs: ['parts, tools or materials it needs'] }), 'Lantern Rig', '');
  assert.equal(o.needs, undefined);
});

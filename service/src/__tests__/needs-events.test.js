// Life Needs change only on events (intuition/needs.js, board 486): no clock decay, Social drifts
// only after 72 h with no talk, a stale bar nudges nothing. Usage: node service/src/__tests__/needs-events.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-needs-'));
process.env.PAN_DEV = '1';
const assert = (await import('node:assert/strict')).default;
const N = await import('../intuition/needs.js');
assert.equal(N.driftOver('nourishment', 30), 0, 'no meal for 30 h: no change without an event');
assert.equal(N.driftOver('safety', 1000), 0);
assert.equal(N.driftOver('social', 48), 0, 'social holds for 3 days');
assert.equal(N.driftOver('social', 82), 10, 'then 1 point an hour');
console.log('needs-events: all passed');
process.exit(0);

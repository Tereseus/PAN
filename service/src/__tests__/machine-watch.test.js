// Machine watch (machine-watch.js, board 1196): one phone warning per problem, ProDesk 2 and 3 left
// out. Fresh database, made-up machines.
// Usage: node --test service/src/__tests__/machine-watch.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-mwatch-'));
process.env.PAN_DEV = '1';
const { noteEvent, machinesNow, leftOut } = await import('../machine-watch.js');

const H = 3600_000;
test('one warning per problem; again after it clears or 12 h', () => {
  const told = [];
  const notify = (t, b) => told.push(`${t}: ${b}`);
  const ev = (kind, subject, at, line = 'Drive D: has 9 GB free') => noteEvent({ device_id: 'box-a', device_name: 'Box A', kind, subject, line }, { now: at, notify });
  assert.equal(ev('disk_low', 'D:', 1000).warn, true);
  assert.equal(ev('disk_low', 'D:', 2000).warn, false, 'same problem, not again');
  assert.equal(ev('disk_low', 'E:', 3000).warn, true, 'another drive is another problem');
  ev('ok', 'disk_low:D:', 4000, 'Drive D: has room again');
  assert.equal(ev('disk_low', 'D:', 5000).warn, true, 'back after it cleared');
  assert.equal(ev('disk_low', 'D:', 5000 + 13 * H).warn, true, 'after 12 h');
  assert.equal(told.length, 4);
});

test('ProDesk 2 and 3 are left out', () => {
  for (const n of ['homeprodesk2', 'ProDesk 3 (work)', 'prodesk-2', 'BOXPRODESK3']) assert.equal(leftOut(n), true, n);
  for (const n of ['homeprodesk1', 'ProDesk 1', 'Minipc-Box', 'mint']) assert.equal(leftOut(n), false, n);
  const r = noteEvent({ device_id: 'homeprodesk2', kind: 'memory_low', line: 'x' });
  assert.equal(r.ok, false);
});

test('machines list: open problems only, left-out machines hidden', () => {
  const now = 100 * H;
  noteEvent({ device_id: 'box-b', device_name: 'Box B', kind: 'memory_low', line: 'Memory nearly full' }, { now: now - 2 * H });
  noteEvent({ device_id: 'box-b', device_name: 'Box B', kind: 'process_growing', subject: 'msedge', line: 'Edge grew to 30 GB' }, { now: now - H });
  noteEvent({ device_id: 'box-b', device_name: 'Box B', kind: 'ok', subject: 'memory_low:', line: 'Memory fine again' }, { now: now - H / 2 });
  const list = machinesNow({ now, devices: [{ hostname: 'box-b', name: 'Box B', online: 1 }, { hostname: 'homeprodesk3', name: 'ProDesk 3' }] });
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].problems.map((p) => p.kind), ['process_growing']);
});

// Turns slower after a code update (perf-watch.js, board 454). Usage: node service/src/__tests__/perf-watch.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-perf-'));
process.env.PAN_DEV = '1';
process.env.PAN_NO_FAULT_WATCH = '1';
const assert = (await import('node:assert/strict')).default;
const P = await import('../perf-watch.js');

const now = Date.UTC(2026, 11, 2, 20), start = now - 3 * 3600_000;
let n = 0;
const line = (at, model, out, extra = {}) => JSON.stringify({ at, turn: `t${n++}`, stage: 'steps', parts: { model_id: model, first_out_ms: out, hub_ms: 40 }, ...extra });
const lines = [];
for (let i = 0; i < 30; i++) lines.push(line(start - (40 - i) * 600_000, 'syrinx-r24', 900 + (i % 5) * 20));
for (let i = 0; i < 15; i++) lines.push(line(start + (i + 1) * 300_000, 'syrinx-r24', 1500 + (i % 5) * 20));
// The cloud model: as fast as before. Bench turns never count.
for (let i = 0; i < 20; i++) lines.push(line(start - (30 - i) * 600_000, 'cloud', 2000));
for (let i = 0; i < 14; i++) lines.push(line(start + (i + 1) * 300_000, 'cloud', 2100));
for (let i = 0; i < 20; i++) lines.push(line(start + i * 1000, 'cloud', 9000, { bench: true }));
lines.push('not json', '{"stage":"reads"}');

const turns = P.turnsFrom(lines);
assert.equal(turns.length, 79, 'bench and broken lines are left out');
const r = P.compareAround(turns, start, { now });
assert.equal(r.checked.length, 2);
assert.deepEqual(r.slower.map((s) => s.model), ['syrinx-r24']);
assert.equal(r.slower[0].before_ms, 940);

// Kept as a fault once per start, with the numbers.
const kept = [];
const note = (...a) => kept.push(a);
P.checkAfterStart({ startAt: start, now, lines, note });
P.checkAfterStart({ startAt: start, now, lines, note });
assert.equal(kept.length, 1);
assert.match(kept[0][1], /slower after a code update \(syrinx-r24\)/);
assert.match(kept[0][2], /first word 1\.5 s, was 0\.9 s/);

// Too few turns after the start: nothing is decided yet.
P._reset();
assert.equal(P.compareAround(turns.filter((t) => t.at < start + 5 * 300_000), start, { now }).checked.length, 0);
console.log('perf-watch: all passed');
process.exit(0);

// pan-client's machine watch rules (board 1196): what counts as memory nearly full, a drive nearly
// full, a program leaking or left over, and a gap that means the machine was off or frozen.
// pan-client.js goes to machines as one file, so the test cuts its marked pure block out and runs it.
// Usage: node service/src/__tests__/pan-client-watch.test.js
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '../../../pan-client/pan-client.js'), 'utf8');
const begin = src.indexOf('// ── Machine watch decisions (pure) ── BEGIN');
const end = src.indexOf('// ── Machine watch decisions (pure) ── END');
if (begin < 0 || end < 0) { console.log('FAIL pure block markers not found'); process.exit(1); }
const { watchLeftOut, memoryLow, drivesLow, programsToWarn, downGap, gb } =
  new Function(`"use strict";\n${src.slice(begin, end)}\nreturn { watchLeftOut, memoryLow, drivesLow, programsToWarn, downGap, gb };`)();

let failed = 0;
function test(name, fn) { try { fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }
const H = 3600_000;

test('ProDesk 2 and 3 left out, others not', () => {
  assert.equal(watchLeftOut('homeprodesk2'), true);
  assert.equal(watchLeftOut('x', 'ProDesk 3 (work)'), true);
  assert.equal(watchLeftOut('homeprodesk1', 'Minipc-Box', 'mint'), false);
});

test('memory nearly full', () => {
  assert.equal(memoryLow(900, 32768), true);
  assert.equal(memoryLow(3000, 32768), false, '9% free is fine');
  assert.equal(memoryLow(2000, 32768), true, 'under 8%');
  assert.equal(memoryLow(700, 8192), true);
  assert.equal(memoryLow(1500, 8192), false, '18% free');
});

test('drives nearly full', () => {
  const low = drivesLow([{ name: 'C:', freeGb: 22, totalGb: 476 }, { name: 'D:', freeGb: 12, totalGb: 1000 }, { name: 'E:', freeGb: 30, totalGb: 64 }, { name: 'F:', freeGb: 1, totalGb: 2 }]);
  assert.deepEqual(low.map((d) => d.name), ['C:', 'D:'], 'C: under 10%, D: under 15 GB; E: fine; F: too small to count');
  assert.equal(drivesLow([{ name: 'F:', freeGb: 360, totalGb: 3726 }]).length, 0, 'a big drive with 360 GB free is not nearly full');
  assert.equal(drivesLow([{ name: 'F:', freeGb: 45, totalGb: 3726 }]).length, 1, 'under 50 GB on a big drive is');
});

test('a program growing like a leak', () => {
  const now = 100 * H;
  const seen = { 'msedge|42': [{ at: now - 5 * H, mb: 2000 }, { at: now - 2 * H, mb: 9000 }, { at: now, mb: 18000 }] };
  const w = programsToWarn(seen, now);
  assert.equal(w.length, 1);
  assert.equal(w[0].kind, 'growing');
  assert.equal(programsToWarn(seen, now, ['msedge']).length, 0, 'marked normal');
});

test('a leftover holding a lot for days', () => {
  const now = 200 * H;
  const seen = { 'node|7': Array.from({ length: 10 }, (_, i) => ({ at: now - (72 - i * 8) * H, mb: 10240 })) };
  const w = programsToWarn(seen, now);
  assert.equal(w.length, 1);
  assert.equal(w[0].kind, 'holding');
  assert.ok(w[0].days >= 3);
});

test('steady big programs and short ones are fine', () => {
  const now = 200 * H;
  assert.equal(programsToWarn({ 'ollama|1': [{ at: now - 3 * H, mb: 6000 }, { at: now, mb: 6100 }] }, now).length, 0);
  assert.equal(programsToWarn({ 'big|2': [{ at: now - 10 * H, mb: 9000 }, { at: now, mb: 9000 }] }, now).length, 0, 'not 3 days yet');
});

test('a gap in the log means it was down', () => {
  assert.equal(downGap(null, 1000, 300_000), null);
  assert.equal(downGap(0, 9 * 60_000, 300_000), null, 'under 10 min');
  assert.deepEqual(downGap(0, 90 * 60_000, 300_000), { from: 0, to: 90 * 60_000, minutes: 90 });
});

test('sizes read plainly', () => {
  assert.equal(gb(1536), '1.5 GB');
  assert.equal(gb(18432), '18 GB');
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

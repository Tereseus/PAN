// More fault sources (fault-reports.js watchFaults, task 1092): a code update that did not start
// is kept as a fault, with nothing personal. Usage: node service/src/__tests__/fault-sources.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-fault-sources-'));
process.env.PAN_DEV = '1';
process.env.PAN_NO_FAULT_WATCH = '1';
const assert = (await import('node:assert/strict')).default;
const { run } = await import('../db.js');
const F = await import('../fault-reports.js');
const check = F.watchFaults({ every: 3_600_000 });
run(`INSERT INTO events (session_id, event_type, data) VALUES ('system', 'craft_swap_aborted', :d)`,
  { ':d': JSON.stringify({ phase: 'health_failed', reason: 'boot failed in C:/Users/someone/x.js' }) });
check();
const rows = F.faultReports(20).filter((r) => r.part === 'hub');
assert.equal(rows.length, 1);
assert.match(rows[0].what, /code update did not start \(health_failed\)/);
assert.ok(!/someone/.test(rows[0].detail), 'paths are taken out');
check();
assert.equal(F.faultReports(20).filter((r) => r.part === 'hub')[0].times, 1, 'the same event is counted once');
console.log('fault-sources: all passed');
process.exit(0);

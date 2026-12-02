// Forge (forge.js, board 459): picks a report, drafts a fix on a copy, runs the tests, keeps the diff.
// Claude is a stand in here. Usage: node service/src/__tests__/forge.test.js
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-forge-'));
process.env.PAN_DEV = '1';
process.env.PAN_NO_FAULT_WATCH = '1';
const assert = (await import('node:assert/strict')).default;
const F = await import('../forge.js');
const R = await import('../fault-reports.js');

// Which report: a hub fault seen twice, a slowdown, a complaint with a fix in its diagnosis.
const rows = [
  { id: 1, kind: 'fault', part: 'hub', what: 'an error nobody caught', times: 1, last_at: 5 },
  { id: 2, kind: 'fault', part: 'phone', what: 'crash', times: 9, last_at: 9 },
  { id: 3, kind: 'complaint', diagnosis: 'What went wrong: x\nFix: y', last_at: 7 },
  { id: 4, kind: 'complaint', diagnosis: 'The turns do not show the problem. Fix: none', last_at: 8 },
  { id: 5, kind: 'fault', part: 'hub', what: 'turns got slower after a code update (x)', times: 1, last_at: 6 },
  { id: 6, kind: 'fault', part: 'hub', what: 'boom', times: 3, last_at: 10, fix_state: 'drafted' },
];
assert.equal(F.pickReport(rows).id, 3, 'newest fit: the complaint with a fix');
assert.equal(F.pickReport(rows.filter((r) => r.id !== 3)).id, 5, 'then the slowdown; a phone fault and a done one are left');
assert.equal(F.pickReport([rows[0]]), null, 'a fault seen once is not enough');
assert.equal(F.easternHour(Date.UTC(2026, 11, 3, 7)), 2);
assert.deepEqual(F.lastJson('work...\n{"summary":"s","tests":[],"sure":true}\n'), { summary: 's', tests: [], sure: true });

// A real run on a copy: the stand in adds a test file that passes.
R.noteFault('hub', 'boom in the test', 'detail');
R.noteFault('hub', 'boom in the test', 'detail');
const id = R.faultReports(5).find((r) => r.what === 'boom in the test').id;
let seen = null;
const out = await F.forge(id, { ask: async (prompt, o) => {
  seen = { prompt, cwd: o.cwd, data: o.env.PAN_DATA_DIR };
  writeFileSync(join(o.cwd, 'service/src/__tests__/forge-made.test.js'), "console.log('made: ok');\n");
  return { ok: true, out: 'done\n{"summary":"Added a test.","tests":["service/src/__tests__/forge-made.test.js"],"sure":true}', err: '' };
} });
assert.match(seen.prompt, /boom in the test/);
assert.ok(seen.cwd.includes('forge'), 'Claude works in the copy');
assert.notEqual(seen.data, process.env.PAN_DATA_DIR, 'and never on the real data folder');
assert.equal(out.fix_state, 'drafted');
const kept = R.getReport(id);
assert.equal(kept.fix_state, 'drafted');
assert.equal(JSON.parse(kept.fix_tests)[0].pass, true);
assert.match(R.reportFixDiff(id), /forge-made\.test\.js/);
// The running code is untouched.
const here = dirname(fileURLToPath(import.meta.url));
assert.ok(!existsSync(join(here, 'forge-made.test.js')));
console.log('forge: all passed');
process.exit(0);

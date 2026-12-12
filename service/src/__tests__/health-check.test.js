// The owner, Dec 9: plain problems from a computer's health reading. node service/src/__tests__/health-check.test.js
import assert from 'node:assert/strict';
import { healthProblems } from '../health-check.js';
const now = Date.parse('2026-12-09T22:00:00Z');
assert.deepEqual(healthProblems({ at: '2026-12-09T21:00:00Z', os: 'windows', disks: [{ name: 'SSD', health: 'Healthy', wear_pct: 3 }] }, now), []);
const bad = healthProblems({ at: '2026-12-09T21:00:00Z', os: 'windows', disks: [{ name: 'SSD', health: 'Warning', wear_pct: 91, read_errors: 2 }], hardware_errors_7d: 1, bluescreens_7d: 1, unexpected_restarts_7d: 5 }, now).map((p) => p.key);
for (const k of ['disk:SSD:health', 'disk:SSD:wear', 'disk:SSD:errors', 'whea', 'bsod', 'restarts']) assert.ok(bad.includes(k), k);
const lin = healthProblems({ at: '2026-12-09T21:00:00Z', os: 'linux', disks: [{ model: 'NVMe', critical_warning: '', selftest: 'success' }], kernel_7d: { memory_errors: 2, gpu_errors: 3 } }, now).map((p) => p.key);
assert.deepEqual(lin.sort(), ['mem', 'xid']);
assert.equal(healthProblems({ at: '2026-12-01T00:00:00Z' }, now)[0].key, 'stale');
console.log('health-check ok');

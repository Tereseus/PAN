// Board 1353: the owner's rules for lending a computer. node service/src/__tests__/compute-rules.test.js
import assert from 'node:assert/strict';
import { inHours, heldBy } from '../compute-rules.js';
assert.equal(inHours('01:00-07:00', 3 * 60), true);
assert.equal(inHours('01:00-07:00', 12 * 60), false);
assert.equal(inHours('22:00-06:00', 23 * 60), true, 'wraps past midnight');
assert.equal(inHours('22:00-06:00', 7 * 60), false);
const st = { at: Date.now(), desktop_session: true, owner_idle_s: 900, games_running: 0, on_battery: false };
const night = new Date(2026, 11, 9, 3, 0);
assert.deepEqual(heldBy({ allowed: true, rules: { hours: '01:00-07:00' }, status: st, now: night }), []);
assert.match(heldBy({ allowed: true, rules: { hours: '01:00-07:00' }, status: st, now: new Date(2026, 11, 9, 14, 0) }).join(), /only takes jobs/);
assert.match(heldBy({ allowed: true, status: { ...st, owner_idle_s: 30 }, now: night }).join(), /someone is using it/);
assert.match(heldBy({ allowed: false, status: st, now: night }).join(), /not turned on jobs/);
assert.match(heldBy({ allowed: true, rules: { on_battery: false }, status: { ...st, on_battery: true }, now: night }).join(), /battery/);
console.log('compute-rules ok');

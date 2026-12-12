// Task 1359, Dec 10: the hub's Tailscale adapter with only a 169.254 address. node service/src/__tests__/tailnet-watch.test.js
import assert from 'node:assert/strict';
import { tailnetState, inTailnet, makeWatch } from '../tailnet-watch.js';
// Documentation addresses only (public repo): 198.51.100.x stands in for a tailnet address here.
const fake = (a) => a.startsWith('198.51.100.');
const v4 = (address) => ({ family: 'IPv4', address });
assert.equal(tailnetState({ Tailscale: [v4('198.51.100.10')], Ethernet: [v4('192.0.2.83')] }, fake), 'ok');
assert.equal(tailnetState({ Tailscale: [v4('192.0.2.99')], Ethernet: [v4('192.0.2.83')] }, fake), 'no-address');
assert.equal(inTailnet('192.0.2.99'), false);
assert.equal(inTailnet('198.51.100.10'), false);
assert.equal(tailnetState({ Ethernet: [v4('192.0.2.83')] }), 'no-adapter');
assert.equal(tailnetState({ Tailscale: [{ family: 'IPv6', address: 'fe80::1' }] }), 'no-adapter');
let t = 0, state = 'no-address', restarts = 0;
const step = makeWatch({ now: () => t, read: () => state, restart: () => restarts++, log: () => {} });
assert.equal(step(), 'waiting');           // one miss is not enough
assert.equal(step(), 'restarted');
assert.equal(restarts, 1);
t += 60_000; step(); t += 60_000;
assert.equal(step(), 'held');              // not again within 30 minutes
t += 30 * 60_000; step();
assert.equal(restarts, 2);
state = 'ok'; assert.equal(step(), 'ok');
state = 'no-adapter'; step(); step(); assert.equal(restarts, 2);   // Tailscale off on purpose: left alone
console.log('tailnet-watch ok');

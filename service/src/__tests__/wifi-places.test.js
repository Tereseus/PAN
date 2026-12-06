// Wi-Fi places (intuition/place.js, board 1058): a network's place is learned from fresh close
// fixes and used when the turn has no fresh fix; a network seen in two places is never used.
// Usage: node service/src/__tests__/wifi-places.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-wifi-places-'));
process.env.PAN_DEV = '1';
const assert = (await import('node:assert/strict')).default;
const P = await import('../intuition/place.js');

const fix = (o = {}) => ({ lat: 40.0, lng: 22.0, address: 'Harbour Street', accuracy: 20, age_s: 5, speed: 0, ...o });

// Pure parts
let r = P.learnWifiPlace(null, fix());
assert.equal(P.wifiPlaceOf(r), null, 'one fix is not enough');
r = P.learnWifiPlace(r, fix({ lat: 40.001 }));
assert.equal(P.wifiPlaceOf(r).address, 'Harbour Street', 'two close fixes agree');
const moved = P.learnWifiPlace(r, fix({ lat: 41.5 }));
assert.equal(P.wifiPlaceOf(moved), null, 'a network seen far away travels (a hotspot): never used');

// Through notePhonePlace
P.notePhonePlace({ gps: fix(), wifi: { id: 'abc123' } });
P.notePhonePlace({ gps: fix(), wifi: { id: 'abc123' } });
// Hours later, indoors: the phone still sends its old fix, now 3 hours old, and the same network.
P.notePhonePlace({ gps: fix({ lat: 39.0, address: 'Old Square', age_s: 3 * 3600 }), wifi: { id: 'abc123' } });
const last = P.lastPlace();
assert.equal(last.address, 'Harbour Street', 'the known network is where he is');
assert.equal(last.via, 'wifi');
assert.ok(last.age_ms < 5000, 'and it is now');
assert.match(P.placeOwnLine(fix({ address: 'Old Square', age_s: 3 * 3600 })), /Harbour Street/, 'a stale turn fix does not say "now"');
assert.match(P.placeOwnLine(fix({ address: 'Pier Road', age_s: 3, lat: 40.02 })), /Pier Road/, 'a fresh turn fix still does');
// An unknown network teaches nothing without a fresh fix.
P.notePhonePlace({ gps: fix({ age_s: 4000 }), wifi: { id: 'zzz' } });
assert.equal(P.lastPlace().address, 'Harbour Street');
console.log('wifi-places: all passed');
process.exit(0);

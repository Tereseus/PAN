// His turn with no fix of its own (the car unit) uses his phone's last real fix for the weather;
// a bench turn and a turn with its own fix are left alone (board 1180).
// Usage: node service/src/__tests__/weather-lastfix.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-lastfix-'));
process.env.PAN_DEV = '1';

const assert = (await import('node:assert/strict')).default;
await import('../db.js');
const { withLastFix } = await import('../router.js');
const { notePhoneGps } = await import('../intuition/place.js');
const { resolveLocation } = await import('../weather.js');

let failed = 0;
function test(name, fn) { try { fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

test('no fix known: nothing made up', () => {
  assert.equal(withLastFix(null, 'car-unit'), null);
  assert.equal(resolveLocation(withLastFix({ phone: {} }, 'car-unit')), null);
});

notePhoneGps({ lat: 10.5, lng: 20.25, address: 'Elm Street 3, Riverton' });

test('car turn without a fix: the phone\'s last fix, said as such', () => {
  const s = withLastFix({ car: true }, 'car-unit');
  const loc = resolveLocation(s);
  assert.equal(loc.lat, 10.5);
  assert.equal(loc.lon, 20.25);
  assert.match(loc.label, /Riverton; his phone's last fix, \d+ min ago/);
  assert.equal(s.car, true);
});

test('a turn with its own fix keeps it', () => {
  const own = { phone: { gps: { lat: 1, lng: 2, address: 'here' } } };
  assert.equal(withLastFix(own, 'pixel'), own);
});

test('bench turns never get his place', () => {
  assert.equal(withLastFix(null, 'pixel-bench'), null);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

// Board 1353: files back to the hub, in pieces, resumable, checked. node service/src/__tests__/results-store.test.js
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-results-'));
const R = await import('../results-store.js');
const data = crypto.randomBytes(3_000_000);
const sha = crypto.createHash('sha256').update(data).digest('hex');
assert.match(R.checkAsk({ job: 'a/b', name: 'x', size: 1, sha256: sha }), /job/);
assert.match(R.checkAsk({ job: 'j', name: '../x', size: 1, sha256: sha }), /name/);
const t = R.newUpload({ job: 'render-1', name: 'frame.png', size: data.length, sha256: sha });
assert.ok(t.ok);
let r = await R.putPiece(t.token, 5, data.subarray(0, 10));
assert.equal(r.code, 409, 'only the next piece');
r = await R.putPiece(t.token, 0, data.subarray(0, 1_000_000));
assert.equal(r.received, 1_000_000);
R._resetForTests();   // as after a restart: goes on from the book
assert.equal(R.uploadState(t.token).received, 1_000_000);
r = await R.putPiece(t.token, 1_000_000, data.subarray(1_000_000));
assert.equal(r.state, 'done');
assert.ok(readFileSync(join(process.env.PAN_DATA_DIR, 'results', 'render-1', 'frame.png')).equals(data));
const bad = R.newUpload({ job: 'render-1', name: 'b.bin', size: 4, sha256: '0'.repeat(64) });
r = await R.putPiece(bad.token, 0, Buffer.from('abcd'));
assert.equal(r.code, 422, 'a wrong hash is refused');
console.log('results-store ok');

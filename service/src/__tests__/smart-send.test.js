// The one dropdown at the top of Privacy (board 1222): smart-more.js smartSendMode / setSmartSend
// and PUT /api/v1/setup/smart-model/send. Same setting as the two old switches (smart_model_more).
// Runs on a fresh database in a temp folder, no PAN server.
// Usage: node service/src/__tests__/smart-send.test.js

import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-smart-send-'));
process.env.PAN_DEV = '1';

const { run } = await import('../db.js');
const S = await import('../smart-more.js');

assert.equal(S.smartSendMode(), 'off', 'unset is off');
assert.equal(S.setSmartSend('on'), 'on');
assert.equal(S.smartSendMode(), 'on');
assert.equal(S.smartMoreOn('phone'), true);
assert.equal(S.smartMoreAll('phone'), false);
assert.equal(S.setSmartSend('all'), 'all');
assert.equal(S.smartMoreAll('phone'), true, 'all is the old "send everything" switch');
assert.equal(S.setSmartSend('OFF'), 'off');
assert.equal(S.smartMoreOn('phone'), false);
assert.equal(S.setSmartSend('everything'), null, 'an unknown mode is refused');
assert.equal(S.smartSendMode(), 'off', 'and changes nothing');
// A hand-set 'bench' reads back as bench, so the dropdown never overwrites it by just opening.
run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model_more', 'bench', datetime('now'))");
assert.equal(S.smartSendMode(), 'bench');
// The old switches still agree with the dropdown.
S.setSmartMore(true);
assert.equal(S.smartSendMode(), 'on');
S.setSmartAll(true);
assert.equal(S.smartSendMode(), 'all');

// The route.
const express = (await import('express')).default;
const { default: router } = await import('../routes/smart-model.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.user = { role: req.headers['x-role'] || 'owner' }; next(); });
app.use('/s', router);
const srv = app.listen(0);
const port = srv.address().port;
const put = (body, role = 'owner') => fetch(`http://127.0.0.1:${port}/s/send`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-role': role }, body: JSON.stringify(body) });
try {
  let r = await put({ mode: 'on' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, send: 'on', more: true, all: false });
  r = await put({ mode: 'nope' });
  assert.equal(r.status, 400);
  r = await put({ mode: 'all' }, 'person');
  assert.equal(r.status, 403, 'owner only');
  assert.equal(S.smartSendMode(), 'on', 'a person changes nothing');
  console.log('smart-send: all passed');
} finally { srv.close(); }

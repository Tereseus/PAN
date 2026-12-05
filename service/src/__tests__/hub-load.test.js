// The hub's load for the home screen widget (board 1231): hub-load.js and GET /api/v1/jobs/running/load.
// Runs on a fresh database in a temp folder, no PAN server.
// Usage: node service/src/__tests__/hub-load.test.js

import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-hub-load-'));
process.env.PAN_DEV = '1';

const L = await import('../hub-load.js');

// Pure parts.
const t = (user, sys, idle) => ({ times: { user, nice: 0, sys, idle, irq: 0 } });
const a = L.cpuTimes([t(100, 50, 850), t(100, 50, 850)]);
assert.deepEqual(a, { idle: 1700, total: 2000 });
const b = L.cpuTimes([t(160, 70, 870), t(130, 60, 910)]);   // 80 + 40 busy of 200 more
assert.equal(L.cpuPercent(a, b), 60);
assert.equal(L.cpuPercent(a, a), null, 'nothing passed');
assert.equal(L.cpuPercent(null, b), null);

// A reading has numbers in range.
await new Promise((r) => setTimeout(r, 450));
const r1 = L.hubLoad();
assert.ok(r1.cpu === null || (r1.cpu >= 0 && r1.cpu <= 100), `cpu ${r1.cpu}`);
assert.ok(r1.ram_total_gb > 0 && r1.ram_used_gb > 0 && r1.ram_used_gb <= r1.ram_total_gb);
assert.ok(r1.cores >= 1);
assert.ok(Array.isArray(r1.top));

// The route, owner only.
const express = (await import('express')).default;
const { default: router } = await import('../routes/jobs-running.js');
const app = express();
app.use((req, _res, next) => { req.user = { role: req.headers['x-role'] || 'owner' }; next(); });
app.use('/j', router);
const srv = app.listen(0);
const port = srv.address().port;
try {
  await new Promise((r) => setTimeout(r, 450));
  let r = await fetch(`http://127.0.0.1:${port}/j/load`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(typeof j.cpu === 'number', `a percent once two readings are apart: ${j.cpu}`);
  assert.ok(j.ram_total_gb > 0);
  r = await fetch(`http://127.0.0.1:${port}/j/load`, { headers: { 'x-role': 'person' } });
  assert.equal(r.status, 403, 'owner only');
  console.log('hub-load: all passed');
} finally { srv.close(); setTimeout(() => process.exit(0), 50); }

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-slots-'));
const { slotFile, restoreSlot, saveSlotSoon, serverProps, slotDir, _resetSlotKeep } = await import('../slot-keep.js');

test('the slot file carries the model and the build, nothing else', () => {
  assert.equal(slotFile('hub', '9c7ccda1c9c3d695', 'b1-39febd2ad'), 'hub--9c7ccda1c9c3d695--b1-39febd2ad.slot0.bin');
  assert.equal(slotFile('reader', 'a b/c', ''), 'reader--a-b-c.slot0.bin');
});

test('no saved file: nothing is put back and the server is not asked', async () => {
  assert.equal(await restoreSlot(1, 'missing.slot0.bin'), null);
});

test('props give the model file and the build; one save waits at a time', async () => {
  _resetSlotKeep();
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/props') return res.end(JSON.stringify({ model_path: String.raw`C:\models\blobs\sha256-9c7ccda1c9c3d6953bc3`, build_info: 'b12284-9e9619d03' }));
      res.end(JSON.stringify({ n_saved: 2400, timings: { save_ms: 80 } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    assert.deepEqual(await serverProps(port), { build: 'b12284-9e9619d03', model: '9c7ccda1c9c3d695' });
    slotDir();
    assert.equal(saveSlotSoon(port, 'x.slot0.bin', { now: Date.now() }), true);
    assert.equal(saveSlotSoon(port, 'x.slot0.bin', { now: Date.now() }), false, 'one save at a time');
  } finally {
    _resetSlotKeep();
    srv.closeAllConnections();
    srv.close();
  }
});

// The night index build (night-index.js, board 1350): its own thread and its own connection, so the
// main thread keeps answering while the whole events table is read.
import { parentPort, workerData } from 'node:worker_threads';
import { getDb } from './db-registry.js';

const db = getDb('main');
for (const sql of workerData?.sql || []) {
  const name = (sql.match(/INDEX IF NOT EXISTS (\w+)/) || [])[1] || sql.slice(0, 40);
  const t0 = Date.now();
  try {
    db.exec(sql);
    parentPort.postMessage({ name, ok: true, ms: Date.now() - t0 });
  } catch (e) {
    parentPort.postMessage({ name, ok: false, error: String(e.message || e).slice(0, 200), ms: Date.now() - t0 });
  }
}

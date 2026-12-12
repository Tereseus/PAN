// The backfill starts after where it stopped (board 1350, Dec 11): it used to walk the whole events
// table on every run. Rows with no text are skipped by the worker without a model, so no Ollama here.
// Usage: PAN_DATA_DIR=<empty scratch dir> node service/src/__tests__/backfill-mark.test.js
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
const assert = (await import('node:assert/strict')).default;
if (!process.env.PAN_DATA_DIR) { console.log('set PAN_DATA_DIR to an empty scratch folder'); process.exit(1); }
process.env.PAN_DEV = '1';
const { run, get, db } = await import('../db.js');
const { EMBED_DIM } = await import('../memory/embeddings.js');
// The vector table as memory-search.js makes it, without starting its own backfill.
(await import('sqlite-vec')).load(db);
run(`CREATE VIRTUAL TABLE IF NOT EXISTS event_embeddings USING vec0(embedding float[${EMBED_DIM}])`);

const add = (n) => { for (let i = 0; i < n; i++) run(`INSERT INTO events (session_id, event_type, data) VALUES ('t', 'Note', '{}')`); };
const runWorker = () => new Promise((resolve, reject) => {
  const w = new Worker(fileURLToPath(new URL('../memory-search-worker.js', import.meta.url)), { workerData: { scope: 'main', concurrency: 2 } });
  w.on('message', (m) => { if (process.env.DEBUG_BF) console.log('worker:', JSON.stringify(m).slice(0, 200)); if (m.type === 'done') resolve(m.result); });
  w.on('error', reject);
  w.on('exit', () => resolve(null));
});
const mark = () => Number(String(get(`SELECT value FROM settings WHERE key = 'embeddings_scan_after'`)?.value || '0').replace(/"/g, ''));
const maxId = () => get('SELECT MAX(id) AS m FROM events').m;

add(30);
await runWorker();
assert.equal(mark(), maxId(), 'after a run the mark is the newest event');
const first = mark();
add(5);
await runWorker();
assert.equal(mark(), maxId(), 'the next run reads only the new ones and moves on');
assert.ok(mark() > first);
console.log('all passed');
process.exit(0);

// The main database's memory search reads, on a thread of their own (board 1350, Dec 11): the
// full-text match and the event rows it returns. better-sqlite3 is synchronous, so on the main
// thread a read that waits on the disk froze the whole hub for its length: on Dec 10 a voice turn's
// recall took 3.35 s and every other request, stream and phone waited with it (report 187).
//
// Separate from memory-vector-worker.js on purpose: that thread loads every vector first (30 s to
// 4.5 min after a swap), and a text search must never wait behind that load.
// It opens the file itself and read-only, as the vector thread does. Nothing here writes.
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3-multiple-ciphers');

const { path } = workerData;
const db = new Database(path, { readonly: true });
db.pragma("cipher = 'sqlcipher'");
db.pragma(`key = '${readFileSync(join(dirname(path), 'pan.key'), 'utf-8').trim()}'`);

const fts = db.prepare(`
  SELECT events_fts.rowid AS id, bm25(events_fts) AS score
  FROM events_fts
  WHERE events_fts MATCH ?
  ORDER BY score
  LIMIT ?
`);

// The newest active facts with their embeddings (memory/semantic.js): 0.3 to 2.7 s on the main
// thread when the disk was cold (Dec 11, every 10 minutes and after every fact stored).
const facts = db.prepare(`SELECT * FROM semantic_facts WHERE valid_until IS NULL ORDER BY created_at DESC LIMIT 300`);

parentPort.on('message', ({ id, kind, query, limit, ids }) => {
  try {
    let rows = [];
    if (kind === 'fts') rows = fts.all(query, limit);
    else if (kind === 'facts') rows = facts.all();
    else if (kind === 'rows' && Array.isArray(ids) && ids.length) {
      rows = db.prepare(`
        SELECT id, session_id, event_type, data, created_at, trust_origin, context_safe
        FROM events
        WHERE id IN (${ids.map(() => '?').join(',')}) AND context_safe = 1
      `).all(...ids);
    }
    parentPort.postMessage({ id, rows });
  } catch (e) {
    parentPort.postMessage({ id, error: e.message });
  }
});

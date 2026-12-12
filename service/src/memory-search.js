// PAN Hybrid Memory Search
//
// Combines SQLite FTS5 (lexical) with sqlite-vec (semantic vector search)
// over the events table, then fuses the two ranked lists with Reciprocal
// Rank Fusion (RRF). This is the same recipe production RAG systems use.
//
// FTS5 catches exact matches: names, IDs, file paths, "did I ever say X".
// Vector search catches meaning: "find conversations LIKE this one".
// Neither covers both. Both together = production hybrid retrieval.
//
// Scoping: every call accepts a `scope` parameter that's resolved through
// db-registry.js. Today only `main` exists. Tomorrow `incognito`, `org-*`,
// `phone-*`, etc. will plug in with zero changes here.

import { createRequire } from 'module';
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const sqliteVec = require('sqlite-vec');

import { getDb } from './db-registry.js';
import { get as _settingsGet } from './db.js';
import { embed, embedQuery, embedForWriteDetailed, toBlob, EMBED_DIM, EMBED_MODEL } from './memory/embeddings.js';
import { privatizeSearch } from './privacy.js';
import { NEVER_EMBED_SQL } from './event-filters.js';

// Track which DB handles already have the vec extension loaded + tables
// initialized. Loading the extension twice is harmless but slow; the table
// creation is idempotent. We cache the init so search calls are cheap.
const initialized = new WeakSet();

/**
 * Version-gated embedding table migration.
 *
 * Stores embedding_dim + embedding_model in the settings table as a version
 * stamp. On boot:
 *   - If no stamp exists (first tracked boot): probe-insert a 0-vector to
 *     detect whether the existing vec table is dimensionally compatible.
 *     Incompatible (or missing) → drop + recreate + write stamp.
 *     Compatible → no-op + write stamp.
 *   - If stamp exists and matches current config: nothing to do.
 *   - If stamp exists but config has drifted (dim or model changed): drop +
 *     recreate + update stamp. Old vectors are semantically meaningless across
 *     model boundaries anyway.
 *
 * Returns true if the table was (re)built and a backfill is needed.
 */
function migrateEmbeddingTable(db) {
  const storedDim   = db.prepare(`SELECT value FROM settings WHERE key = 'embedding_dim'`).get();
  const storedModel = db.prepare(`SELECT value FROM settings WHERE key = 'embedding_model'`).get();
  const currentDim   = String(EMBED_DIM);
  const currentModel = EMBED_MODEL;

  // ── First-time setup: migration tracking not yet written ─────────────────
  if (!storedDim || !storedModel) {
    // Check table existence first — "missing" and "wrong dim" are distinct states
    // that warrant different log messages and have different row counts.
    const tableExists = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='event_embeddings'`
    ).get();

    // Only probe if the table actually exists — probing a missing table would
    // throw "no such table" which is NOT a dimension error and shouldn't be
    // caught as one.
    let tableCompatible = false;
    if (tableExists) {
      try {
        const testVec = new Float32Array(EMBED_DIM).fill(0);
        db.prepare(`INSERT INTO event_embeddings(rowid, embedding) VALUES (-1, ?)`)
          .run(Buffer.from(testVec.buffer));
        db.prepare(`DELETE FROM event_embeddings WHERE rowid = -1`).run();
        tableCompatible = true;
      } catch (err) {
        if (!/dimension/i.test(err.message)) throw err;
        tableCompatible = false; // dimension mismatch — table exists but wrong dim
      }
    }
    // tableCompatible=false covers both: table missing (tableExists=falsy) and
    // table exists with wrong dimension.

    if (!tableCompatible) {
      const existingCount = tableExists
        ? (db.prepare(`SELECT COUNT(*) as c FROM event_embeddings`).get()?.c ?? 0)
        : 0;
      if (existingCount > 0) {
        console.warn(`[PAN MemorySearch] migration: dimension mismatch on first-tracked boot — dropping ${existingCount} stale rows (incompatible with ${currentModel}@${currentDim})`);
      } else if (tableExists) {
        console.log(`[PAN MemorySearch] migration: empty vec table with wrong dim — rebuilding for ${currentModel}@${currentDim}`);
      } else {
        console.log(`[PAN MemorySearch] migration: no vec table yet — creating for ${currentModel}@${currentDim}`);
      }
      db.exec(`DROP TABLE IF EXISTS event_embeddings`);
      db.exec(`CREATE VIRTUAL TABLE event_embeddings USING vec0(embedding float[${EMBED_DIM}])`);
    }
    // If tableCompatible=true the table already exists with the right dim — nothing to do.

    // Write version stamp so future boots skip the probe entirely
    db.prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('embedding_dim',   ?, datetime('now','localtime'))`).run(currentDim);
    db.prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('embedding_model', ?, datetime('now','localtime'))`).run(currentModel);
    return !tableCompatible; // true = needs backfill
  }

  // ── Subsequent boots: check for config drift ──────────────────────────────
  if (storedDim.value !== currentDim || storedModel.value !== currentModel) {
    let existingCount = 0;
    try { existingCount = db.prepare(`SELECT COUNT(*) as c FROM event_embeddings`).get()?.c ?? 0; } catch {}
    console.warn(`[PAN MemorySearch] migration: embedding config changed — ${storedModel.value}@${storedDim.value} → ${currentModel}@${currentDim}. Dropping ${existingCount} rows and rebuilding.`);
    db.exec(`DROP TABLE IF EXISTS event_embeddings`);
    db.exec(`CREATE VIRTUAL TABLE event_embeddings USING vec0(embedding float[${EMBED_DIM}])`);
    db.prepare(`UPDATE settings SET value = ?, updated_at = datetime('now','localtime') WHERE key = 'embedding_dim'`).run(currentDim);
    db.prepare(`UPDATE settings SET value = ?, updated_at = datetime('now','localtime') WHERE key = 'embedding_model'`).run(currentModel);
    return true; // needs backfill
  }

  return false; // no migration needed — table and stamp match current config
}

/**
 * Idempotent: load sqlite-vec into this DB handle, run embedding migration,
 * and ensure the event_embeddings vec0 virtual table exists and is correctly
 * dimensioned. Safe to call repeatedly — only runs once per DB handle.
 */
function ensureInitialized(db) {
  if (initialized.has(db)) return;
  try {
    sqliteVec.load(db);
  } catch (err) {
    // Already loaded for this connection — extensions can throw on re-load.
    if (!/already loaded|already exists/i.test(err.message)) throw err;
  }
  // Version-gated migration. Handles: fresh DB, stale dim, model change.
  // After this returns, event_embeddings is guaranteed to exist and match EMBED_DIM.
  const needsBackfill = migrateEmbeddingTable(db);
  initialized.add(db);
  if (needsBackfill) {
    // Fire backfill in the background — don't block server boot or the
    // calling insert/search path. Progress logged every 200 embeddings.
    setImmediate(() => backfillEmbeddings().catch(err => {
      console.error('[PAN MemorySearch] backfill error:', err.message);
    }));
  }
}

/**
 * Pull the searchable text out of an event row. Mirrors what `extractEventText`
 * does in db.js but kept here so memory-search can be self-contained.
 */
function eventText(row) {
  if (!row) return '';
  const data = row.data || '';
  // Most events store JSON in `data`. Try to grab a meaningful field.
  try {
    const obj = JSON.parse(data);
    if (typeof obj === 'string') return obj;
    if (obj.prompt) return String(obj.prompt);
    if (obj.text) return String(obj.text);
    if (obj.message) return String(obj.message);
    if (obj.content) return String(obj.content);
    return JSON.stringify(obj).slice(0, 2000);
  } catch {
    return String(data).slice(0, 2000);
  }
}

// Sentinel blob for events with no embeddable text. Inserted into event_embeddings
// so the backfill query never re-visits them. Unit vector on dim 0 — valid in
// vec0 (non-zero, L2-normalised), but won't match any real semantic embedding.
const _SENTINEL_VEC = new Float32Array(EMBED_DIM);
_SENTINEL_VEC[0] = 1.0;
const _SENTINEL_BLOB = Buffer.from(_SENTINEL_VEC.buffer);

/**
 * Embed a single event into the vec0 table. Idempotent: replaces an existing
 * embedding for the same rowid. Called from indexEvent() below and from the
 * backfill job.
 * Returns:
 *   true    — real embedding written
 *   'skip'  — no embeddable content; sentinel written so backfill skips this row in future
 *   false   — Ollama unavailable; nothing written
 */
async function embedEvent(db, eventRow) {
  ensureInitialized(db);
  const id = parseInt(eventRow.id, 10);
  if (!Number.isInteger(id)) throw new Error('embedEvent: bad event id ' + eventRow.id);
  // vec0 doesn't support UPSERT — delete-then-insert is the documented pattern.
  // vec0 also rejects bound parameters for the rowid column (sqlite-vec quirk:
  // "Only integers are allowed for primary key values"), even when the JS
  // value IS an integer. Workaround: inline the rowid into the SQL. eventRow.id
  // comes from a trusted internal SELECT against our own table, so injection
  // is not a concern — but we still hard-cast to integer for safety.
  const text = eventText(eventRow);
  if (!text || text.length < 4) {
    // No meaningful content — write sentinel so backfill never re-processes this event.
    db.prepare(`DELETE FROM event_embeddings WHERE rowid = ${id}`).run();
    db.prepare(`INSERT INTO event_embeddings(rowid, embedding) VALUES (${id}, ?)`).run(_SENTINEL_BLOB);
    return 'skip';
  }
  const r = await embedForWriteDetailed(text);
  if (r.hard) {
    // Unembeddable at every slice size (e.g. a multi-MB paste). Sentinel it now
    // so the backfill never inherits it as a head-of-queue blocker.
    db.prepare(`DELETE FROM event_embeddings WHERE rowid = ${id}`).run();
    db.prepare(`INSERT INTO event_embeddings(rowid, embedding) VALUES (${id}, ?)`).run(_SENTINEL_BLOB);
    return 'skip';
  }
  if (r.unavailable) return false;  // Ollama unavailable — skip, never write keyword fallback to vec table
  const blob = toBlob(r.vec);
  db.prepare(`DELETE FROM event_embeddings WHERE rowid = ${id}`).run();
  db.prepare(`INSERT INTO event_embeddings(rowid, embedding) VALUES (${id}, ?)`).run(blob);
  return true;
}

/**
 * Background-friendly backfill: walks events that don't yet have an embedding
 * and embeds them in batches. Safe to call on startup; it short-circuits when
 * everything is already indexed. Designed to NOT block server boot — caller
 * should kick this off in a setImmediate / async tick.
 */
let _backfillAborted = false;
let _backfillRunning = false; // legacy — only the unused _mainThread fn reads this
function abortBackfill() {
  _backfillAborted = true;     // legacy path
  if (_backfillWorker) {
    try { _backfillWorker.postMessage({ type: 'abort' }); }
    catch (e) { console.warn('[PAN MemorySearch] failed to send abort to worker:', e.message); }
  }
}

// Worker-thread backfill — see memory-search-worker.js for the full loop.
//
// Before this refactor the backfill ran on the MAIN Node thread. Every
// vec0 vector-index INSERT was a synchronous 100-500ms CPU burst (HNSW
// graph maintenance over 200k+ vectors) that froze the HTTP server, the
// WebSocket layer, Carrier's perf probes, and everything else. Dashboards
// went unresponsive even though Ollama itself was on a separate machine —
// the bottleneck was the local index write, not the embedding compute.
//
// Now: backfillEmbeddings spawns a Worker thread that opens its own
// better-sqlite3 connection and does the writes on a separate Node event
// loop. SQLite is in WAL mode (see db-registry.js), which lets the worker
// (writer) and the main thread (readers serving HTTP) touch the database
// simultaneously without lock contention. Dashboard endpoints stay
// responsive even during 24/7 backfill.
//
// The worker also lets us keep going from where it left off across Craft
// swaps — the existing event_embeddings rows persist, and the next worker
// start just picks up the remaining unindexed events.
let _backfillWorker = null;
let _backfillLastStats = { indexed: 0, total: 0, added: 0, rate: 0, etaMin: null };

async function backfillEmbeddings(scope = 'main', concurrency = 1) {
  if (_backfillWorker) {
    console.log('[PAN MemorySearch] backfill: worker already running — skipping duplicate invocation');
    return null;
  }
  // Persistent disable — survives Craft swaps. Set via:
  //   UPDATE settings SET value = 'true' WHERE key = 'embeddings_backfill_disabled'
  // or POST /api/v1/memory/backfill-disable. Until cleared, the backfill
  // never runs even though it's auto-scheduled on Craft boot.
  try {
    const disabledRow = _settingsGet(`SELECT value FROM settings WHERE key = 'embeddings_backfill_disabled'`);
    if (disabledRow && /^"?true"?$/i.test(disabledRow.value)) {
      console.log('[PAN MemorySearch] backfill: skipped — embeddings_backfill_disabled setting is true');
      return { indexed: 0, total: 0, added: 0, skipped: 'disabled_via_setting' };
    }
  } catch {}

  const { Worker } = await import('node:worker_threads');
  const { fileURLToPath } = await import('node:url');
  const workerUrl = new URL('./memory-search-worker.js', import.meta.url);

  return new Promise((resolve, reject) => {
    let resolved = false;
    _backfillWorker = new Worker(fileURLToPath(workerUrl), {
      workerData: { scope, concurrency },
    });

    _backfillWorker.on('message', (msg) => {
      if (msg?.type === 'progress' && msg.stats) {
        _backfillLastStats = { ...msg.stats, running: true };
      } else if (msg?.type === 'log') {
        console.log(`[${msg.tag}] ${msg.message}`);
      } else if (msg?.type === 'done') {
        _backfillLastStats = { ...(msg.result || {}), rate: 0, etaMin: 0, running: false };
        if (!resolved) { resolved = true; resolve(msg.result); }
      } else if (msg?.type === 'error') {
        console.error('[PAN MemorySearch] worker error:', msg.error);
        if (!resolved) { resolved = true; reject(new Error(msg.error)); }
      }
    });

    _backfillWorker.on('error', (err) => {
      console.error('[PAN MemorySearch] worker crashed:', err.message);
      if (!resolved) { resolved = true; reject(err); }
    });

    _backfillWorker.on('exit', (code) => {
      if (code !== 0) console.warn(`[PAN MemorySearch] worker exited with code ${code}`);
      _backfillWorker = null;
      if (!resolved) {
        resolved = true;
        resolve(_backfillLastStats);
      }
    });
  });
}

// Original main-thread backfill code preserved below for reference, but
// the export now goes through the worker. Don't call _backfillEmbeddings_mainThread
// directly — it will block the event loop for hours.
// eslint-disable-next-line no-unused-vars
async function _backfillEmbeddings_mainThread(scope = 'main', concurrency = 1) {
  if (_backfillRunning) {
    console.log('[PAN MemorySearch] backfill: already running — skipping duplicate invocation');
    return null;
  }
  _backfillAborted = false;
  _backfillRunning = true;
  try {
  const db = getDb(scope);
  ensureInitialized(db);

  const totalEvents = db.prepare('SELECT COUNT(*) as c FROM events').get().c;
  const indexedStart = db.prepare('SELECT COUNT(*) as c FROM event_embeddings').get().c;
  if (indexedStart >= totalEvents) {
    console.log(`[PAN MemorySearch] backfill: ${indexedStart}/${totalEvents} — already complete`);
    return { indexed: indexedStart, total: totalEvents, added: 0 };
  }

  const needed = totalEvents - indexedStart;
  console.log(`[PAN MemorySearch] backfill starting: ${indexedStart}/${totalEvents} indexed, ${needed} to embed (concurrency=${concurrency})`);

  let added = 0;
  // Pool-level failure tracking — shared across all workers so 5 failures
  // anywhere in the pool trigger the backoff, not per-worker independently.
  let poolConsecFails = 0;
  let poolBackoffUntil = 0;
  let poolBackoffTier = 0;
  const POOL_FAIL_LIMIT = 5;
  // Exponential-tier backoff. The previous flat 30s meant a fresh wave of
  // 5 Ollama failures fired every 30 seconds whenever Ollama was offline,
  // and with a 19k-event backlog that meant constant CPU + log churn that
  // wedged the dashboard. New schedule: 30s → 2min → 10min → 30min →
  // 30min (capped). Resets to tier 0 on the first successful embed.
  const POOL_BACKOFF_TIERS_MS = [30_000, 120_000, 600_000, 1_800_000];

  // Rate tracking — one log line per minute with actual embeds/sec.
  let rateWindowStart = Date.now();
  let rateWindowAdded = 0;
  const RATE_LOG_MS = 60_000;

  function logRate() {
    const elapsed = (Date.now() - rateWindowStart) / 1000;
    if (elapsed < 1) return;
    const rate = rateWindowAdded / elapsed;
    const remaining = needed - added;
    const etaMin = rate > 0 ? Math.round(remaining / rate / 60) : Infinity;
    console.log(
      `[PAN MemorySearch] backfill: ${rate.toFixed(1)}/sec — ` +
      `${indexedStart + added}/${totalEvents} embedded ` +
      `(ETA ~${etaMin === Infinity ? '∞' : etaMin + 'min'})`
    );
    rateWindowStart = Date.now();
    rateWindowAdded = 0;
  }

  function _triggerPoolBackoff() {
    const tierIdx = Math.min(poolBackoffTier, POOL_BACKOFF_TIERS_MS.length - 1);
    const backoffMs = POOL_BACKOFF_TIERS_MS[tierIdx];
    poolBackoffUntil = Date.now() + backoffMs;
    poolBackoffTier++;
    const human = backoffMs >= 60_000 ? `${Math.round(backoffMs/60_000)}min` : `${Math.round(backoffMs/1000)}s`;
    console.warn(`[PAN MemorySearch] backfill: pool paused ${human} after ${POOL_FAIL_LIMIT} consecutive Ollama failures (tier ${tierIdx + 1}/${POOL_BACKOFF_TIERS_MS.length})`);
    poolConsecFails = 0;
  }

  async function processRow(row) {
    try {
      const ok = await embedEvent(db, row);
      if (ok === true) {
        added++;
        rateWindowAdded++;
        poolConsecFails = 0;
        poolBackoffTier = 0; // Ollama is back — reset the escalation
      } else if (ok === 'skip') {
        // No-content event — sentinel written, not an Ollama failure
        poolConsecFails = 0;
      } else {
        // false = embedForWrite returned null — Ollama unavailable on write path
        poolConsecFails++;
        if (poolConsecFails >= POOL_FAIL_LIMIT) {
          _triggerPoolBackoff();
        }
      }
    } catch (err) {
      console.warn(`[PAN MemorySearch] backfill embed failed for event ${row.id}:`, err.message);
      poolConsecFails++;
      if (poolConsecFails >= POOL_FAIL_LIMIT) {
        _triggerPoolBackoff();
        return;
      }
    }
  }

  // Fetch rows in DB batches; process each batch as concurrent chunks of
  // `concurrency` rows. Workers share poolConsecFails so any worker's failure
  // counts toward the pool-wide backoff threshold.
  const DB_BATCH = concurrency * 10;
  while (true) {
    if (_backfillAborted) {
      console.log('[PAN MemorySearch] backfill aborted');
      break;
    }

    // Pool-level backoff: pause before issuing any new work to Ollama.
    const now = Date.now();
    if (now < poolBackoffUntil) {
      const wait = poolBackoffUntil - now;
      console.log(`[PAN MemorySearch] backfill: pool backing off ${Math.ceil(wait / 1000)}s`);
      await new Promise(r => setTimeout(r, wait));
      poolConsecFails = 0;
    }

    const batch = db.prepare(`
      SELECT id, event_type, data
      FROM events
      WHERE id NOT IN (SELECT rowid FROM event_embeddings)
      ORDER BY id ASC
      LIMIT ?
    `).all(DB_BATCH);
    if (batch.length === 0) break;

    for (let i = 0; i < batch.length; i += concurrency) {
      if (_backfillAborted) break;
      // Mid-batch backoff check: failures in the current chunk may have
      // set poolBackoffUntil — break out and let the outer loop wait.
      if (Date.now() < poolBackoffUntil) break;

      const chunk = batch.slice(i, i + concurrency);
      await Promise.all(chunk.map(row => processRow(row)));

      if (Date.now() - rateWindowStart >= RATE_LOG_MS) logRate();
    }

    // Yield between DB batches so the event loop stays responsive.
    await new Promise(r => setImmediate(r));
  }

  if (added > 0) logRate();
  console.log(`[PAN MemorySearch] backfill complete: +${added} embeddings (${indexedStart + added}/${totalEvents} total)`);
  return { indexed: indexedStart + added, total: totalEvents, added };
  } finally {
    _backfillRunning = false;
  }
}

// The vector half of a search for the main database, off the main thread. On it, sqlite-vec's
// scan froze the whole hub for its length, so the vectors live in memory on a thread of their own
// (memory-vector-worker.js). The first search after a start waits for them to load.
let _vectors = null;

function vectorWorker(path) {
  if (_vectors) return _vectors;
  const worker = new Worker(new URL('./memory-vector-worker.js', import.meta.url), { workerData: { path, dim: EMBED_DIM } });
  const pending = new Map();
  // `loading` until the worker says the first full read of the vector table is over.
  const v = { worker, pending, next: 1, loading: true };
  const fail = (err) => {
    v.loading = false;
    if (_vectors === v) _vectors = null;
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  worker.on('message', (msg) => {
    if (msg.log) {
      if (msg.loaded) v.loading = false;
      console.log(`[PAN MemorySearch] ${msg.log}`);
      return;
    }
    v.loading = false;   // an answer or an error: the load is over either way
    const p = pending.get(msg.id);
    if (!p) return;   // already timed out
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.rows);
  });
  worker.on('error', fail);
  worker.on('exit', () => fail(new Error('vector thread exited')));
  worker.unref();
  _vectors = v;
  return v;
}

// True while a job is reading much of the database from disk: the embedding backfill
// worker, or the vector thread's first load (30 s to 4.5 min on the hub after a swap).
// Both run off the main thread, but they saturate the disk, and a main-thread query that
// needs cold pages then waits on it. A recap read that is 0.5 s on a quiet hub took 72 s
// during a backfill on 2026-11-30 and got the Craft swapped as wedged. Work that can wait
// (session recaps) checks this first.
function diskBusy() {
  return _backfillWorker !== null || !!_vectors?.loading;
}

// A voice turn calls this first: the vectors take 8 s to load, and a recall that found them
// missing would get FTS alone.
function warmVectors() {
  if (!_vectors) vectorWorker(getDb('main').name).worker.postMessage({});
}

function vectorSearch(path, blob, limit, timeoutMs) {
  const v = vectorWorker(path);
  const id = v.next++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      v.pending.delete(id);
      reject(new Error(`vector search over ${timeoutMs}ms`));
    }, timeoutMs);
    const done = (fn) => (value) => { clearTimeout(timer); fn(value); };
    v.pending.set(id, { resolve: done(resolve), reject: done(reject) });
    v.worker.postMessage({ id, blob, limit });
  });
}

// The text half of a search of the main database, and the rows it returns, off the main thread
// as well (board 1350, Dec 11; memory-read-worker.js). On Dec 10 a voice turn's recall took 3.35 s
// there and froze the whole hub with it. Returns the rows, or null to read in place: not the main
// encrypted database (tests, other scopes), or the thread failed. Past READ_WAIT_MS the turn gets
// no rows rather than waiting on a stalled disk; the hub itself stays free either way.
const READ_WAIT_MS = 8000;
let _reader = null;
let _readerBroken = false;
function readWorker(path) {
  if (_reader) return _reader;
  const worker = new Worker(new URL('./memory-read-worker.js', import.meta.url), { workerData: { path } });
  const r = { worker, pending: new Map(), next: 1 };
  const fail = (err) => {
    if (_reader === r) _reader = null;
    for (const p of r.pending.values()) p.reject(err);
    r.pending.clear();
  };
  worker.on('message', (msg) => {
    const p = r.pending.get(msg.id);
    if (!p) return;
    r.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.rows);
  });
  worker.on('error', (err) => { _readerBroken = true; fail(err); });
  worker.on('exit', () => fail(new Error('read thread exited')));
  worker.unref();
  console.log('[PAN MemorySearch] text search reads now on their own thread');
  _reader = r;
  return r;
}
async function readOffThread(db, msg) {
  if (_readerBroken || process.env.VITEST || db !== getDb('main')) return null;
  const path = db.name;
  if (!path || !existsSync(join(dirname(path), 'pan.key'))) return null;
  const r = readWorker(path);
  const id = r.next++;
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { r.pending.delete(id); reject(Object.assign(new Error(`read over ${READ_WAIT_MS}ms`), { slow: true })); }, READ_WAIT_MS);
      r.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      r.worker.postMessage({ id, ...msg });
    });
  } catch (err) {
    console.warn(`[PAN MemorySearch] ${msg.kind} read off the main thread: ${err.message}`);
    // Slow: nothing, never the same read again on the main thread. A query error (an FTS
    // grammar slip) is the caller's to see, so it is thrown as before.
    if (err.slow) return [];
    if (/exited/.test(err.message)) return null;
    throw err;
  }
}

/**
 * Nearest events by meaning, for keyword search to fall back on (GET
 * /dashboard/api/events?q=, which pan_search calls). Returns [{ id, distance }],
 * nearest first, or [] when anything is slow or down: the query embedding gets
 * embedTimeoutMs, the vector thread vecTimeoutMs. Main database only, through the
 * same off-thread vectors as searchMemory, so nothing here scans on the main thread.
 * The first call after a start finds the vectors still loading and returns [];
 * that call starts the load, so the next one works.
 */
async function nearestEventIds(query, { k = 10, embedTimeoutMs = 1500, vecTimeoutMs = 2500 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  try {
    const vec = await embedQuery(q, embedTimeoutMs);
    if (!vec || vec.length !== EMBED_DIM) return [];
    const rows = await vectorSearch(getDb('main').name, toBlob(vec), Math.max(1, Math.min(50, k)), vecTimeoutMs);
    return rows || [];
  } catch (err) {
    console.warn('[PAN MemorySearch] meaning fallback skipped:', err.message);
    return [];
  }
}

/**
 * Hybrid search. Runs FTS5 and vector search in parallel, then fuses the
 * two ranked lists with reciprocal rank fusion.
 *
 *   RRF(d) = Σ 1 / (k + rank_i(d))
 *
 * RRF is parameter-free, well-studied, and beats nearly every weighted
 * combination scheme without tuning. k=60 is the standard from the original
 * Cormack et al. paper.
 *
 * @param {string} query - free-form search text
 * @param {object} opts
 * @param {string} opts.scope - DB scope tag (default 'main')
 * @param {number} opts.limit - max results returned (default 20)
 * @param {number} opts.candidates - per-method candidate pool size (default 60)
 * @param {number} opts.vecTimeoutMs - how long to wait for the vector half (default 30 s)
 * @returns {Promise<Array>} merged + ranked results with event metadata
 */
async function searchMemory(query, opts = {}) {
  const scope = opts.scope || 'main';
  const limit = Math.max(1, Math.min(100, opts.limit || 20));
  const candidates = Math.max(limit, opts.candidates || 60);
  const db = getDb(scope);
  ensureInitialized(db);

  if (!query || !query.trim()) return [];
  const q = query.trim();

  // ---------- FTS5 (lexical) ----------
  // Sanitize the query for FTS5: strip characters that would break the
  // MATCH grammar, fall back to a phrase query if a token starts with a
  // special character. We OR the tokens for recall.
  let ftsRows = [];
  try {
    const ftsQuery = q
      .replace(/["()*]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map(t => t.length > 1 ? `"${t}"*` : `"${t}"`)
      .join(' OR ');
    if (ftsQuery) {
      const off = await readOffThread(db, { kind: 'fts', query: ftsQuery, limit: candidates });
      ftsRows = off || db.prepare(`
        SELECT events_fts.rowid AS id, bm25(events_fts) AS score
        FROM events_fts
        WHERE events_fts MATCH ?
        ORDER BY score
        LIMIT ?
      `).all(ftsQuery, candidates);
    }
  } catch (err) {
    console.warn('[PAN MemorySearch] FTS5 query failed:', err.message);
  }

  // ---------- Vector (semantic) ----------
  // Bug #461: embed() goes through Ollama and can hang for 10-20s when the
  // embeddings service is degraded — which silently stalls every voice prompt
  // because routeStream awaits searchMemory. Wrap the embed call in a hard
  // timeout (default 500ms) so we degrade to FTS5-only instead of hanging.
  // RRF below will still produce a reasonable ranking from FTS hits alone.
  // Caller can override via opts.embedTimeoutMs (e.g. consolidation jobs that
  // can afford to wait longer).
  const embedTimeoutMs = opts.embedTimeoutMs ?? 500;
  let vecRows = [];

  // opts.skipVector: run lexical search ONLY, and return immediately.
  //
  // #461 above bounded the embed() call because it is network work that can
  // hang. It assumed the vec0 query itself was cheap. Measured on this DB
  // (2026-09-16, 130,744 rows x 1024 dims): FTS5 takes 2ms, the vec0 MATCH
  // takes 4,168ms and 5,768ms. sqlite-vec has no ANN index - every query is a
  // brute-force scan of every vector.
  //
  // better-sqlite3 is SYNCHRONOUS, so that scan freezes the entire event loop:
  // every other request, every in-flight SSE stream, for 4-6 seconds. It is
  // the cause of the [loop-block] 6000ms entries in hub.log, which appear
  // immediately after every turn classified intent=memory action=recall.
  //
  // So the main database's vectors live on their own thread (vectorSearch): by 2026-11-05 that
  // scan took 8 to 21.7 s at 159k rows. opts.vecTimeoutMs is how long this search waits for it:
  // past that it returns what FTS found. The other scopes are small and scan in place.
  //
  // The every-turn paths still skip it: lexical recall at 2ms beats semantic recall that holds
  // up every reply.
  if (opts.skipVector) {
    if (opts.caller) console.log(`[PAN MemorySearch] FTS-only for caller=${opts.caller} (vec scan skipped)`);
  } else {
  try {
    const qVec = await Promise.race([
      embed(q),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`embed timeout >${embedTimeoutMs}ms — ollama likely degraded`)),
          embedTimeoutMs
        )
      ),
    ]);
    const blob = toBlob(qVec);
    vecRows = scope === 'main'
      ? await vectorSearch(db.name, blob, candidates, opts.vecTimeoutMs ?? 30_000)
      : db.prepare(`
        SELECT rowid AS id, distance
        FROM event_embeddings
        WHERE embedding MATCH ?
        ORDER BY distance
        LIMIT ?
      `).all(blob, candidates);
  } catch (err) {
    // Fall through to FTS5-only ranking — the function still returns useful
    // results from lexical hits. Logged at warn level so the degradation is
    // visible in console without crashing the search path.
    console.warn(`[PAN MemorySearch] vec query failed (FTS-only fallback for caller=${opts.caller || 'search'}):`, err.message);
  }
  }

  // ---------- Reciprocal Rank Fusion ----------
  const RRF_K = 60;
  const fused = new Map(); // id -> { id, rrf, ftsRank, vecRank }
  ftsRows.forEach((row, i) => {
    const cur = fused.get(row.id) || { id: row.id, rrf: 0, ftsRank: null, vecRank: null };
    cur.rrf += 1 / (RRF_K + (i + 1));
    cur.ftsRank = i + 1;
    fused.set(row.id, cur);
  });
  vecRows.forEach((row, i) => {
    const cur = fused.get(row.id) || { id: row.id, rrf: 0, ftsRank: null, vecRank: null };
    cur.rrf += 1 / (RRF_K + (i + 1));
    cur.vecRank = i + 1;
    fused.set(row.id, cur);
  });

  if (fused.size === 0) return scope === 'main' ? await notesFirst(q) : [];

  // ---------- Hydrate top-N with full event rows ----------
  const ranked = Array.from(fused.values()).sort((a, b) => b.rrf - a.rrf).slice(0, limit);
  const ids = ranked.map(r => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = (await readOffThread(db, { kind: 'rows', ids })) || db.prepare(`
    SELECT id, session_id, event_type, data, created_at, trust_origin, context_safe
    FROM events
    WHERE id IN (${placeholders}) AND context_safe = 1
  `).all(...ids);
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));

  const results = ranked.map(r => {
    const ev = byId[r.id] || null;
    return {
      id: r.id,
      score: r.rrf,
      ftsRank: r.ftsRank,
      vecRank: r.vecRank,
      hit: r.ftsRank && r.vecRank ? 'both' : r.ftsRank ? 'fts' : 'vec',
      event: ev,
      preview: ev ? eventText(ev).slice(0, 280) : '',
    };
  });

  // Apply differential privacy — noise scores and perturb ranking
  const out = privatizeSearch(results, opts.caller || 'search');
  return scope === 'main' ? [...(await notesFirst(q)), ...out].slice(0, Math.max(limit, 2)) : out;
}

// His notes on things (memory/things.js) answer "what is X" in one line, where the raw events
// only show pieces of it: a note whose name the query holds goes first. Loaded late, so this file
// does not pull the intuition code in at import.
async function notesFirst(q) {
  try {
    const { notesForQuery } = await import('./intuition/shelf.js');
    return notesForQuery(q).map((n) => ({ id: `note:${n.name}`, score: 1, ftsRank: null, vecRank: null, hit: 'note', event: null, preview: `${n.name}: ${n.record}` }));
  } catch { return []; }
}

/**
 * "yesterday", "on september 1st", "last tuesday" — turn a spoken time phrase
 * into a date range.
 *
 * WHY THIS EXISTS: neither FTS nor vectors index a date as something you can
 * filter on. FTS matches words, vectors match meaning, and "what did I do
 * yesterday" contains no word that appears in yesterday's events. So every
 * date question either returned unrelated hits or nothing, and the model
 * filled the gap by inventing an answer. Measured 2026-09-19: "what did i work
 * on yesterday" produced a confident description of the wrong day.
 *
 * Returns { from, to, label } in the DB's own 'YYYY-MM-DD HH:MM:SS' localtime
 * format, or null when the text names no time at all.
 */
const _MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
  december: 12, dec: 12,
};
const _DOW = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function _dayBounds(d, label) {
  const p = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return { from: `${day} 00:00:00`, to: `${day} 23:59:59`, label };
}

// Spoken dates arrive as WORDS, not digits. STT gives "september first",
// never "september 1st", so a parser that only accepts \d{1,2} silently fails
// on the most common phrasing PAN actually hears - and the failure is bad,
// because it drops to "I don't have anything saved about that" for a day the
// hub is holding 300 prompts from.
//
// Normalising ordinals to digits up front means the existing month/day
// patterns keep working unchanged, including "the first of september".
const _ORDINAL_WORDS = (() => {
  const base = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth',
    'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth',
    'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
  const map = new Map();
  base.forEach((w, i) => map.set(w, i + 1));
  map.set('thirtieth', 30);
  // Compounds must be registered so they can be matched BEFORE their parts,
  // or 'twenty first' becomes '20 1'.
  for (let i = 1; i <= 9; i++) map.set('twenty ' + base[i - 1], 20 + i);
  map.set('thirty first', 31);
  return map;
})();

// Longest first, so 'twenty first' wins over 'first'.
const _ORDINAL_RE = new RegExp(
  '\\b(' + [..._ORDINAL_WORDS.keys()].sort((a, b) => b.length - a.length).join('|').replace(/ /g, '[\\s-]+') + ')\\b',
  'g'
);

function _digitiseOrdinals(t) {
  return t.replace(_ORDINAL_RE, (w) => {
    const key = w.replace(/[\s-]+/g, ' ');
    const n = _ORDINAL_WORDS.get(key);
    return n === undefined ? w : String(n);
  });
}

export function parseWhen(text, now = new Date()) {
  const t = _digitiseOrdinals(String(text || '').toLowerCase());

  if (/\btoday\b|\bthis morning\b|\bthis afternoon\b|\btonight\b/.test(t)) {
    return _dayBounds(now, 'today');
  }
  if (/\byesterday\b|\blast night\b/.test(t)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return _dayBounds(d, 'yesterday');
  }

  const ago = t.match(/\b(\d{1,2})\s+days?\s+ago\b/);
  if (ago) {
    const d = new Date(now);
    d.setDate(d.getDate() - parseInt(ago[1], 10));
    return _dayBounds(d, `${ago[1]} days ago`);
  }

  // "september 1", "sept 1st", "1 september"
  const mNames = Object.keys(_MONTHS).join('|');
  let m = t.match(new RegExp(`\\b(${mNames})\\w*\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (!m) {
    const m2 = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${mNames})\\w*\\b`));
    if (m2) m = [m2[0], m2[2], m2[1]];
  }
  if (m) {
    const month = _MONTHS[m[1]];
    const day = parseInt(m[2], 10);
    if (month && day >= 1 && day <= 31) {
      // No year spoken: assume the most recent occurrence, never the future.
      let year = now.getFullYear();
      const cand = new Date(year, month - 1, day);
      if (cand > now) year -= 1;
      return _dayBounds(new Date(year, month - 1, day), `${m[1]} ${day}`);
    }
  }

  // "last tuesday" / "on monday" — the most recent one that has already passed.
  const dow = t.match(new RegExp(`\\b(?:last|on)\\s+(${Object.keys(_DOW).join('|')})\\b`));
  if (dow) {
    const want = _DOW[dow[1]];
    const d = new Date(now);
    do { d.setDate(d.getDate() - 1); } while (d.getDay() !== want);
    return _dayBounds(d, dow[1]);
  }

  return null;
}

/**
 * A preview worth showing a model.
 *
 * eventText() falls back to JSON.stringify(obj) when an event has no readable
 * field, so hook rows come back as {"session_id":...,"transcript_path":...}.
 * Those are the majority of FTS hits, and feeding them to the model as
 * "relevant conversation history" is what produced invented answers. Anything
 * that is really just the hook envelope is not history.
 */
export function isReadablePreview(s) {
  const p = String(s || '').trim();
  if (p.length < 12) return false;
  if (/^[[{]/.test(p) && /"(session_id|transcript_path|tool_name|hook_event_name|cwd)"/.test(p)) return false;
  // Mostly punctuation/escapes rather than words.
  const words = p.replace(/[^a-z\s]/gi, ' ').split(/\s+/).filter((w) => w.length > 2);
  return words.length >= 4;
}

/**
 * Everything meaningful that happened in a date range.
 *
 * Date questions cannot be answered by relevance search, so this does not try:
 * it returns the day's own record, newest first, with the hook noise excluded
 * (the same exclusion list the embedder uses) and unreadable rows dropped.
 */
export function searchMemoryByDate({ from, to, limit = 25, scope = 'main', terms = [] } = {}) {
  const db = getDb(scope);
  ensureInitialized(db);

  // A day is not a topic. "what did I do on autokratia today" names BOTH, and
  // taking the newest N rows of the day answered with whatever project happened
  // to be busiest - on 2026-09-22 that was the PAN session, so 19 real Autokratia
  // prompts were never seen and PAN said it had no access to them.
  //
  // Filtering on `data` rather than the preview is deliberate: the hook payload
  // carries `cwd`, so a project name matches every event from that folder even
  // when the sentence he typed never mentions it.
  const useTerms = (terms || []).filter((t) => t && t.length >= 4).slice(0, 4);
  const termSql = useTerms.length
    ? ' AND (' + useTerms.map(() => 'data LIKE ?').join(' OR ') + ')'
    : '';
  const args = [from, to, ...useTerms.map((t) => `%${t}%`), limit * 6];

  const rows = db.prepare(`
    SELECT id, event_type, data, created_at
    FROM events
    WHERE created_at >= ? AND created_at <= ?
      AND event_type NOT IN (${NEVER_EMBED_SQL})
      ${termSql}
    ORDER BY id DESC
    LIMIT ?
  `).all(...args);

  const out = [];
  for (const ev of rows) {
    const preview = eventText(ev).slice(0, 280);
    if (!isReadablePreview(preview)) continue;
    out.push({ id: ev.id, score: 0, ftsRank: null, vecRank: null, hit: 'date', event: ev, preview });
    if (out.length >= limit) break;
  }
  return out;
}


/**
 * Index a freshly inserted event for vector search. Called from db.logEvent()
 * via a hook so new events become searchable as soon as they're written.
 * Async + non-blocking: errors are logged, never thrown into the insert path.
 */
function indexEventForSearch(scope, eventId) {
  // Fire-and-forget. The caller is the synchronous insert path; we don't
  // want to block writes on Ollama embedding latency.
  setImmediate(async () => {
    try {
      const db = getDb(scope);
      const row = db.prepare('SELECT id, event_type, data FROM events WHERE id = ?').get(eventId);
      if (row) await embedEvent(db, row);
    } catch (err) {
      console.warn(`[PAN MemorySearch] indexEventForSearch failed for ${eventId}:`, err.message);
    }
  });
}

function backfillStatus(scope = 'main') {
  try {
    const db = getDb(scope);
    // event_embeddings is a vec0 virtual table, so this connection needs
    // sqlite-vec loaded before it can even be COUNTed. Without this the endpoint
    // returns `no such module: vec0` on a fresh Craft until some other code path
    // (a search, the backfill worker) happens to initialise the handle first --
    // which made a healthy hub look broken for the first ~90s after every boot.
    ensureInitialized(db);
    const total = db.prepare('SELECT COUNT(*) as c FROM events').get().c;
    const indexed = db.prepare('SELECT COUNT(*) as c FROM event_embeddings').get().c;
    // `remaining` used to be total - indexed, which counted every NEVER_EMBED
    // row as outstanding work. On 2026-08-29 that reported 175,272 outstanding
    // when the true backlog was ~17,000: 158,912 of those rows are types the
    // backfill is designed never to touch, so the number could never reach zero
    // and "stalled" was indistinguishable from "finished".
    const embeddable = db.prepare(
      `SELECT COUNT(*) as c FROM events WHERE event_type NOT IN (${NEVER_EMBED_SQL})`
    ).get().c;
    // running reflects whether the worker thread is alive. Live rate + ETA
    // come from the worker's last 'progress' postMessage.
    return {
      total,
      embeddable,
      indexed,
      remaining: Math.max(0, embeddable - indexed),
      running: _backfillWorker !== null,
      worker_thread: true,
      rate_per_sec: _backfillLastStats?.rate ?? 0,
      eta_min: _backfillLastStats?.etaMin ?? null,
      added_this_run: _backfillLastStats?.added ?? 0,
    };
  } catch (err) {
    return { error: err.message };
  }
}

export {
  ensureInitialized,
  searchMemory,
  nearestEventIds,
  warmVectors,
  embedEvent,
  backfillEmbeddings,
  backfillStatus,
  abortBackfill,
  diskBusy,
  indexEventForSearch,
  readOffThread,
};

// Indexes the big events table needs, built at night in their own thread (board 1350, Dec 10 2026).
//
// The hub froze for up to 67 s while he talked (Dec 10 18:24 UTC): "SELECT * FROM events WHERE
// org_id = ? AND event_type = ? ORDER BY created_at DESC" on a 13 GB encrypted database. The events
// table has an index on event_type and one on created_at, not one on both, so a type that is rare
// among the newest rows walked the time index back through most of the table. The same shape is
// behind the ClientRestartAttempt, StewardAction and RouterCommand reads (board 1350 parts a and b).
//
// One index on (event_type, created_at) answers all of them from the index. Building it reads the
// whole table, minutes on the hub, and holds the write lock while it runs, so it is not built at
// boot (a schema.sql line would freeze every Craft start): it is built once, in a worker thread with
// its own connection, between 02:00 and 05:00 New York time, when no voice turn has come for 20
// minutes. Writes on the main thread wait for it (busy_timeout) in that time; nobody is talking.
// That wait is synchronous in better-sqlite3, so the whole Craft stops answering, not only writes:
// the Dec 11 02:01 build (183 s) froze it for 140 s and 37 s. A new index added here costs the same once.
// Setting night_index 'off' stops it. Logs: [night-index].

import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const NIGHT_INDEXES = [
  { name: 'idx_events_type_created', sql: 'CREATE INDEX IF NOT EXISTS idx_events_type_created ON events(event_type, created_at)' },
];
export const QUIET_MS = 20 * 60_000;
const CHECK_MS = 10 * 60_000;

/** Pure: the hour in New York for a time. */
export function nyHour(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
}

/** Pure: whether to build now. missing: index names not in the database; lastTurnAgoMs: since his last voice turn. */
export function shouldBuild({ missing = [], hour = 12, lastTurnAgoMs = 0, off = false, running = false } = {}) {
  if (off || running || !missing.length) return false;
  if (hour < 2 || hour >= 5) return false;
  return lastTurnAgoMs >= QUIET_MS;
}

let running = false;

async function check() {
  if (running) return;
  try {
    const { get } = await import('./db.js');
    const off = String(get("SELECT value FROM settings WHERE key = 'night_index'")?.value || '').replace(/"/g, '').trim().toLowerCase() === 'off';
    const missing = NIGHT_INDEXES.filter((i) => !get("SELECT 1 AS x FROM sqlite_master WHERE type = 'index' AND name = :n", { ':n': i.name })).map((i) => i.name);
    let lastTurnAgoMs = 0;
    try {
      const { timingFile } = await import('./voice-timing.js');
      lastTurnAgoMs = Date.now() - statSync(timingFile()).mtimeMs;
    } catch { lastTurnAgoMs = QUIET_MS; }   // no turns this month: quiet
    if (!shouldBuild({ missing, hour: nyHour(), lastTurnAgoMs, off })) return;
    running = true;
    console.log(`[night-index] building ${missing.join(', ')} in its own thread (quiet ${Math.round(lastTurnAgoMs / 60000)} min)`);
    const { Worker } = await import('node:worker_threads');
    const w = new Worker(fileURLToPath(new URL('./night-index-worker.js', import.meta.url)), {
      workerData: { sql: NIGHT_INDEXES.filter((i) => missing.includes(i.name)).map((i) => i.sql) },
    });
    w.on('message', (m) => console.log(`[night-index] ${m.name || ''} ${m.ok ? `built in ${Math.round(m.ms / 1000)} s` : `failed: ${m.error}`}`));
    w.on('error', (e) => { console.warn('[night-index] worker error:', e.message); running = false; });
    w.on('exit', () => { running = false; });
  } catch (e) {
    running = false;
    console.warn('[night-index] check failed:', e.message);
  }
}

/** From server.js after listen: a check every 10 minutes. */
export function startNightIndex() {
  setInterval(() => { check(); }, CHECK_MS).unref?.();
}

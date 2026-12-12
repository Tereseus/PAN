// His reports go to the ΠAN thread by themselves (board 1270, the owner Dec 6, in the car: when he
// says something is broken, the thread that works on ΠAN should hear of it without him asking).
// Until then a complaint, a report asked for by voice and one sent from the app were kept on the
// hub (his-reports.js, fault_reports) and sent nowhere: 98 of them, sent_at empty.
//
// Now each new one is passed to the thread that works on ΠAN (the thread relay, thread-relay.js,
// job source 'report': nothing is read aloud from the thread's answer) with his words, the turns
// before it and the diagnosis. It waits for the diagnosis (at most DIAG_WAIT_MS) and for a minute
// without more of the same complaint, and sends at most one message per SEND_EVERY_MS, holding
// every report that is ready, so a bad drive is one message, not twenty. The thread is his own
// Claude on his own computer; nothing here goes to an outside model. ΠAN's own faults (kind
// 'fault') are not sent: they are counted errors, and the nightly Forge (forge.js) drafts fixes.
//
// Settings: reports_to_thread 'off' stops it; reports_thread names the thread (default 'pan').
// The dev hub (PAN_DEV) never sends.
import { get, all, run } from './db.js';

export const SEND_EVERY_MS = 5 * 60_000;
export const DIAG_WAIT_MS = 3 * 60_000;
export const SETTLE_MS = 60_000;          // a complaint merges more lines for a while (his-reports.js)
export const MAX_PER_MESSAGE = 6;
// Reports from before this went nowhere for days; sending them all now would bury the thread.
export const SINCE = Date.parse('2026-12-06T13:00:00Z');
const KINDS = ['complaint', 'his_report', 'app'];

/** Pure: the reports ready to go now, oldest first. rows: fault_reports rows (turns may be a JSON string). */
export function readyReports(rows, now = Date.now()) {
  return (rows || [])
    .filter((r) => KINDS.includes(r.kind) && !r.sent_at && (r.first_at || 0) >= SINCE)
    .filter((r) => now - (r.last_at || r.first_at || 0) >= SETTLE_MS)
    .filter((r) => r.diagnosis || now - (r.last_at || r.first_at || 0) >= DIAG_WAIT_MS)
    .sort((a, b) => (a.first_at || 0) - (b.first_at || 0))
    .slice(0, MAX_PER_MESSAGE);
}

const turnsOf = (r) => { try { const t = typeof r.turns === 'string' ? JSON.parse(r.turns) : r.turns; return Array.isArray(t) ? t : []; } catch { return []; } };
const at = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown time');
const HOW = { complaint: 'He complained by voice (ΠAN filed it itself)', his_report: 'He asked ΠAN by voice to file a report', app: 'He sent it from the app (Settings > Send a report)' };

/** Pure: the message for the thread. */
export function reportMessage(reports, ladder = new Map()) {
  const parts = reports.map((r, i) => {
    const turns = turnsOf(r).slice(-6).map((t) => [
      `    ${at(t.at)}${t.path ? `, path ${t.path}` : ''}${Number.isFinite(t.total_ms) ? `, ${(t.total_ms / 1000).toFixed(1)} s` : ''}`,
      `      He: ${t.he_said || '(nothing heard)'}`,
      `      ΠAN: ${t.pan_said || `(nothing${t.reason ? `, quiet: ${t.reason}` : ''})`}`,
    ].join('\n')).join('\n');
    return [
      `${i + 1}. Report #${r.id}, ${HOW[r.kind] || r.kind}, ${at(r.first_at)}${r.times > 1 ? ` (${r.times} lines)` : ''}${r.device ? `, device ${r.device}` : ''}${r.app_version ? `, app ${r.app_version}` : ''}${r.craft ? `, hub ${r.craft}` : ''}`,
      `   His words: "${r.his_words || r.what || ''}"`,
      turns ? `   The turns before it, oldest first:\n${turns}` : '   No turns were kept before it.',
      `   Diagnosis${r.diagnosis_model ? ` (${r.diagnosis_model})` : ''}: ${r.diagnosis ? r.diagnosis.replace(/\n+/g, ' ') : 'not ready'}`,
      ...(ladder.get(r.id) ? [ladder.get(r.id)] : []),
    ].join('\n');
  });
  return [
    `ΠAN fault report${reports.length > 1 ? 's' : ''} from his voice talk (board 1270): he said something was broken. Nobody is waiting on a spoken answer.`,
    ...parts,
    'Find the cause in the hub logs and voice timing, fix what is a real fault (put each on the board), and tell him at the next report what was done.',
  ].join('\n\n');
}

let lastSentAt = 0;
let timer = null;
/** Tests. */
export function _reset() { lastSentAt = 0; }

function setting(key) {
  try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; }
}

/**
 * Send what is ready, if the last message was long enough ago. send(thread, text) queues it
 * (tests pass their own). Returns the ids sent, or [].
 */
export async function sendDue({ now = Date.now(), send = null, rows = null } = {}) {
  if (process.env.PAN_DEV === '1' || process.env.PAN_DEV === 'true') return [];
  if (setting('reports_to_thread').toLowerCase() === 'off') return [];
  if (now - lastSentAt < SEND_EVERY_MS) return [];
  const pool = rows || all(`SELECT * FROM fault_reports WHERE sent_at IS NULL AND kind IN ('complaint', 'his_report', 'app') AND first_at >= :s ORDER BY first_at LIMIT 50`, { ':s': SINCE });
  const ready = readyReports(pool, now);
  if (!ready.length) return [];
  // The model ladder (model-ladder.js, board 1369): a report alike a recent fix try names the next model.
  let ladder = new Map();
  if (!rows) {
    try {
      const { laddersFor } = await import('./model-ladder.js');
      const { lineVector } = await import('./meaning-gate.js');
      const { cosineSimilarity } = await import('./memory/embeddings.js');
      ladder = await laddersFor(ready, { vecOf: (t) => lineVector(t, 3000), cosine: cosineSimilarity, now });
    } catch (e) { console.warn('[report-thread] model ladder:', e.message); }
  }
  const text = reportMessage(ready, ladder);
  const relay = await import('./thread-relay.js');
  const m = relay.matchThread(setting('reports_thread') || 'pan');
  if (!m?.ok || !m.thread) { console.warn('[report-thread] no thread to send to:', m?.reason || 'not found'); return []; }
  const job = send ? await send(m.thread, text) : relay.enqueueJob({ thread: m.thread, text, source: 'report' });
  lastSentAt = now;
  const ids = ready.map((r) => r.id);
  if (!rows) for (const id of ids) run('UPDATE fault_reports SET sent_at = :t WHERE id = :id', { ':t': now, ':id': id });
  console.log(`[report-thread] ${ids.length} report(s) to "${m.thread.title}" (${job?.id || 'sent'}): #${ids.join(', #')}`);
  return ids;
}

/** Checks once a minute from the first import (his-reports.js imports it). */
export function startReportThread({ every = 60_000 } = {}) {
  if (timer) return;
  timer = setInterval(() => { sendDue().catch((e) => console.warn('[report-thread]', e.message)); }, every);
  timer.unref?.();
}

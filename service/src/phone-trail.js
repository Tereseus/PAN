// What he does on his phone (board 1395, the owner Dec 11: "every click or change in every
// application ... shouldn't that be known by you?"). ΠAN's shell on the phone keeps the screens that
// came up, the taps, long presses and what was typed in a field (never a password, never a money app,
// never the notification shade: ShellTrail.kt, ShellClient.kt), and the app sends the new ones every
// few seconds. They are kept here for KEEP_MS and given to the models as a few lines of what he did
// last (trailBlock), so "what was I just doing" and "send it to him" have something to stand on.
import { run, all } from './db.js';

export const KEEP_MS = 7 * 24 * 3600_000;
export const KINDS = new Set(['screen', 'tap', 'long_press', 'typed']);
const LABEL_MAX = 160;

let ready = false;
function schema() {
  if (ready) return;
  run(`CREATE TABLE IF NOT EXISTS phone_trail (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    user_id TEXT,
    at INTEGER NOT NULL,
    app TEXT NOT NULL DEFAULT '',
    pkg TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    by_pan INTEGER NOT NULL DEFAULT 0
  )`);
  try { run('CREATE INDEX IF NOT EXISTS idx_phone_trail_device_at ON phone_trail(device_id, at)'); } catch {}
  ready = true;
}

/** Pure: an entry from the phone as kept, or null when it is not one. */
export function cleanEntry(e, now = Date.now()) {
  if (!e || !KINDS.has(e.kind)) return null;
  const at = Number(e.at);
  if (!Number.isFinite(at) || at > now + 60_000 || now - at > KEEP_MS) return null;
  const pkg = String(e.pkg || '').slice(0, 200);
  if (!pkg) return null;
  return { at, pkg, app: String(e.app || pkg).slice(0, 80), kind: e.kind, label: String(e.label || '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX), by_pan: e.by === 'pan' ? 1 : 0 };
}

let lastPrune = 0;
/** Keeps a batch from the phone. Returns how many were kept. */
export function keepTrail(deviceId, userId, entries, now = Date.now()) {
  if (!deviceId || !Array.isArray(entries)) return 0;
  schema();
  let n = 0;
  for (const raw of entries.slice(0, 500)) {
    const e = cleanEntry(raw, now);
    if (!e) continue;
    run('INSERT INTO phone_trail (device_id, user_id, at, app, pkg, kind, label, by_pan) VALUES (:d, :u, :at, :app, :pkg, :kind, :label, :by)',
      { ':d': String(deviceId), ':u': userId == null ? null : String(userId), ':at': e.at, ':app': e.app, ':pkg': e.pkg, ':kind': e.kind, ':label': e.label, ':by': e.by_pan });
    n++;
  }
  if (now - lastPrune > 3600_000) { lastPrune = now; try { run('DELETE FROM phone_trail WHERE at < :t', { ':t': now - KEEP_MS }); } catch {} }
  if (n) console.log(`[phone-trail] ${deviceId}: ${n} kept`);   // never the words
  return n;
}

/** The entries of the last [minutes], newest last. deviceId null: all his devices. */
export function recentTrail({ deviceId = null, minutes = 15, limit = 200, now = Date.now() } = {}) {
  schema();
  const since = now - minutes * 60_000;
  const rows = deviceId
    ? all('SELECT device_id, at, app, pkg, kind, label, by_pan FROM phone_trail WHERE device_id = :d AND at > :s ORDER BY at DESC LIMIT :n', { ':d': String(deviceId), ':s': since, ':n': limit })
    : all('SELECT device_id, at, app, pkg, kind, label, by_pan FROM phone_trail WHERE at > :s ORDER BY at DESC LIMIT :n', { ':s': since, ':n': limit });
  return rows.reverse();
}

const VERB = { screen: 'opened', tap: 'tapped', long_press: 'long pressed', typed: 'typed' };

/** Pure: the trail as short lines for a model, his own doings only, newest last. '' when none. */
export function trailLines(rows, { now = Date.now(), max = 12 } = {}) {
  const his = (rows || []).filter((r) => !r.by_pan);
  if (!his.length) return '';
  const ago = (at) => { const s = Math.max(0, Math.round((now - at) / 1000)); return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };
  return his.slice(-max).map((r) => {
    const what = r.kind === 'screen' ? `${VERB.screen} ${r.app}${r.label && r.label !== r.app ? `: ${r.label}` : ''}`
      : r.kind === 'typed' ? `${VERB.typed} "${r.label}" in ${r.app}`
      : `${VERB[r.kind] || r.kind} ${r.label ? `"${r.label}"` : 'something'} in ${r.app}`;
    return `- ${ago(r.at)}: ${what}`;
  }).join('\n');
}

/** The block for a model: what he did on his phone in the last minutes, or ''. */
export function trailBlock({ minutes = 10, now = Date.now() } = {}) {
  try {
    const lines = trailLines(recentTrail({ minutes, now }), { now });
    return lines ? `What he did on his phone in the last ${minutes} minutes (ΠAN's shell saw it; his own taps and typing, oldest first):\n${lines}` : '';
  } catch { return ''; }
}

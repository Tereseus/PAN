// ΠAN watches his machines (board 1196, the owner Dec 1). Not a stream of numbers: each ΠAN client
// keeps its own small log on its machine and tells the hub only when something happens:
//   memory_low       memory nearly full (with the programs holding the most)
//   process_growing  one program keeps growing, like a leak, or holds a great deal for days
//   disk_low         a drive nearly full
//   service_down     something that should be running there is not (its own watched list)
//   was_down         the machine was off or frozen: from when to when, and why if the system says
//   ok               a problem it reported before is over
// The hub keeps the events, and his phone gets ONE warning per problem until that problem clears
// or 12 h pass. Nothing here acts on a machine: he decides from the warning.
//
// ProDesk 2 and 3 are left out of everything (the owner, Dec 1: "never touch ProDesk 2 or 3 for
// anything"): their events are refused, never stored, never shown.

import { get, all, run } from './db.js';

export const KINDS = ['memory_low', 'process_growing', 'disk_low', 'service_down', 'was_down', 'ok'];
const LEFT_OUT = /pro\s*-?desk\s*-?[23](?:[^0-9]|$)/i;
const REPEAT_MS = 12 * 3600_000;

/** A machine ΠAN must leave alone (ProDesk 2 and 3). */
export function leftOut(...names) {
  return names.some((n) => LEFT_OUT.test(String(n || '')));
}

let _ready = false;
function ensure() {
  if (_ready) return;
  run(`CREATE TABLE IF NOT EXISTS machine_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    device_name TEXT,
    kind TEXT NOT NULL,
    subject TEXT,
    line TEXT NOT NULL,
    detail TEXT,
    at INTEGER NOT NULL,
    warned INTEGER DEFAULT 0
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_machine_events_dev ON machine_events(device_id, at)`);
  _ready = true;
}

const clean = (s, n) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

/**
 * One event from a client. Returns { ok, warn } (warn: the phone was told) or { ok: false, error }.
 * `notify(title, body)` puts a plain notification on his phone (routes/api.js enqueuePhoneNote).
 */
export function noteEvent({ device_id, device_name, kind, subject = '', line, detail = null }, { now = Date.now(), notify = () => {} } = {}) {
  if (!device_id || !KINDS.includes(kind) || !clean(line, 300)) return { ok: false, error: 'device_id, kind and line needed' };
  if (leftOut(device_id, device_name)) return { ok: false, error: 'left out' };
  ensure();
  const subj = clean(subject, 120);
  const name = clean(device_name, 80) || clean(device_id, 80);
  // The same problem told again within 12 h is kept but not warned twice; "ok" ends the problem.
  let warn = false;
  if (kind !== 'ok') {
    const last = get(`SELECT at FROM machine_events WHERE device_id = :d AND kind = :k AND COALESCE(subject,'') = :s AND warned = 1 ORDER BY at DESC LIMIT 1`,
      { ':d': device_id, ':k': kind, ':s': subj });
    const cleared = last && get(`SELECT 1 AS x FROM machine_events WHERE device_id = :d AND kind = 'ok' AND COALESCE(subject,'') = :s AND at > :t LIMIT 1`,
      { ':d': device_id, ':s': `${kind}:${subj}`, ':t': last.at });
    warn = !last || !!cleared || now - last.at > REPEAT_MS;
  }
  run(`INSERT INTO machine_events (device_id, device_name, kind, subject, line, detail, at, warned) VALUES (:d, :n, :k, :s, :l, :x, :t, :w)`, {
    ':d': clean(device_id, 80), ':n': name, ':k': kind, ':s': kind === 'ok' ? clean(subject, 160) : subj, ':l': clean(line, 300),
    ':x': detail ? JSON.stringify(detail).slice(0, 4000) : null, ':t': now, ':w': warn ? 1 : 0,
  });
  run(`DELETE FROM machine_events WHERE at < :old`, { ':old': now - 30 * 24 * 3600_000 });
  if (warn) { try { notify(name, clean(line, 300)); } catch {} }
  return { ok: true, warn };
}

/**
 * Each machine for the app's Machines card: when it was last heard from, and its open problems
 * (newest event per kind and subject that no "ok" has ended), newest first.
 */
export function machinesNow({ now = Date.now(), devices = [] } = {}) {
  ensure();
  const out = [];
  for (const d of devices) {
    if (leftOut(d.hostname, d.name)) continue;
    const evs = all(`SELECT kind, subject, line, at FROM machine_events WHERE device_id = :d AND at > :since ORDER BY at DESC LIMIT 200`,
      { ':d': d.hostname, ':since': now - 7 * 24 * 3600_000 });
    const open = [];
    const seen = new Set();
    for (const e of evs) {
      if (e.kind === 'ok') { seen.add(e.subject || ''); continue; }
      const key = `${e.kind}:${e.subject || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.kind === 'was_down' && now - e.at > 24 * 3600_000) continue;   // a past outage is news for a day
      open.push({ kind: e.kind, line: e.line, at: e.at });
    }
    out.push({ id: d.hostname, name: d.name || d.hostname, online: !!d.online, last_seen: d.last_seen || null, problems: open.slice(0, 5) });
  }
  return out.sort((a, b) => b.problems.length - a.problems.length || String(a.name).localeCompare(String(b.name)));
}

export function _resetMachineWatch() { _ready = false; }

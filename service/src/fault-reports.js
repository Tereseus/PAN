// Fault reports, part one (task 1092, the owner Nov 27): ΠAN notices its own breakage and keeps a
// report with nothing personal in it: which part, what went wrong, the version, how often, when.
// Memory > Reports on the phone shows them (task 1093). Nothing is sent anywhere yet: where reports
// go without ΠAN servers (a Foundation inbox, or GitHub filled in by a bot) is the owner's call, and
// when it is made every report is still shown, exactly as it would leave, before a yes.
//
// One row per part, fault and version: the same fault again only counts up, so a model that is
// down for an hour is one report, not a thousand.
//
// Part two (the owner, Nov 28): his own reports live in the same table, so Memory > Reports shows
// them too. kind 'fault' is ΠAN's own (above); 'his_report' he asked for by voice, 'complaint' ΠAN
// filed when he said something did not work, 'app' came from Settings > Send a report. Those carry
// his words, the last turns and a diagnosis (his-reports.js). They stay in his own database.

import { readFileSync, existsSync } from 'fs';
import { all, get, run, insert } from './db.js';
import { plainDetail } from './fault-detail.js';

export { plainDetail };

const KEEP = 200;
export const KINDS = ['fault', 'his_report', 'complaint', 'app'];

let schemaReady = false;
function ensureSchema() {
  if (schemaReady) return;
  run(`CREATE TABLE IF NOT EXISTS fault_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part TEXT NOT NULL,
    what TEXT NOT NULL,
    version TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    times INTEGER NOT NULL DEFAULT 1,
    sent_at INTEGER,
    UNIQUE (part, what, version)
  )`);
  // Added Nov 28: his own reports, and which build a report came from in words that mean something
  // (the Craft and the commit; package.json's version never changed).
  for (const col of ["kind TEXT NOT NULL DEFAULT 'fault'", 'his_words TEXT', 'turns TEXT', 'diagnosis TEXT',
    'diagnosis_model TEXT', 'diagnosis_at INTEGER', 'craft TEXT', 'git_commit TEXT', 'app_version TEXT', 'device TEXT',
    // Dec 2: a fix Forge drafted for it (forge.js), never put live by itself.
    'fix_state TEXT', 'fix_summary TEXT', 'fix_diff TEXT', 'fix_tests TEXT', 'fix_at INTEGER']) {
    try { run(`ALTER TABLE fault_reports ADD COLUMN ${col}`); } catch {}
  }
  schemaReady = true;
}

let pkgVersion = null;
function packageVersion() {
  if (pkgVersion) return pkgVersion;
  try { pkgVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || 'unknown'; }
  catch { pkgVersion = 'unknown'; }
  return pkgVersion;
}

/** The build a report came from, in words that name it: the commit, else the Craft, else the
 *  package version (0.4.0 for a year, which told him nothing). A row counts up within one build. */
export function hubVersion() {
  const c = gitCommit();
  if (c) return c;
  const k = craftId();
  return k ? `Craft ${k}` : packageVersion();
}

/** The Craft this hub is (the Carrier numbers them), or null outside one. */
export function craftId() {
  return process.env.PAN_CRAFT_ID || null;
}

// The commit the hub's code came from, read from the repo's own files (no git process). A copy
// with no .git folder has none; PAN_COMMIT can name it then.
let commit;
export function gitCommit(root = new URL('../../', import.meta.url)) {
  if (commit !== undefined) return commit;
  commit = process.env.PAN_COMMIT || null;
  if (commit) return commit;
  try {
    const git = new URL('.git/', root);
    const head = readFileSync(new URL('HEAD', git), 'utf8').trim();
    if (!head.startsWith('ref:')) commit = head.slice(0, 10);
    else {
      const ref = head.slice(4).trim();
      const loose = new URL(ref, git);
      if (existsSync(loose)) commit = readFileSync(loose, 'utf8').trim().slice(0, 10);
      else {
        const line = readFileSync(new URL('packed-refs', git), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
        commit = line ? line.slice(0, 10) : null;
      }
    }
  } catch { commit = null; }
  return commit;
}

function prune() {
  // ΠAN's own faults and his reports are kept apart, so a day of speed lines never pushes his out.
  run(`DELETE FROM fault_reports WHERE kind = 'fault' AND id NOT IN
       (SELECT id FROM fault_reports WHERE kind = 'fault' ORDER BY last_at DESC LIMIT ${KEEP})`);
  run(`DELETE FROM fault_reports WHERE kind != 'fault' AND id NOT IN
       (SELECT id FROM fault_reports WHERE kind != 'fault' ORDER BY last_at DESC LIMIT ${KEEP})`);
}

/** Keep a fault. Never throws: a broken report must not break what it reports on. */
export function noteFault(part, what, detail = '', now = Date.now()) {
  try {
    ensureSchema();
    const p = String(part || 'unknown').slice(0, 40);
    const w = String(what || 'unknown').slice(0, 120);
    run(`INSERT INTO fault_reports (part, what, version, detail, first_at, last_at, craft, git_commit) VALUES (:p, :w, :v, :d, :t, :t, :c, :g)
         ON CONFLICT (part, what, version) DO UPDATE SET times = times + 1, last_at = :t, detail = :d, craft = :c, git_commit = :g`,
      { ':p': p, ':w': w, ':v': hubVersion(), ':d': plainDetail(detail), ':t': now, ':c': craftId(), ':g': gitCommit() });
    prune();
  } catch {}
}

/**
 * Keep one of his reports (kind his_report, complaint or app). The same words from the same kind
 * on the same build count up on one row, with the newest turns. Returns the row id, or null.
 */
export function addReport({ kind, words, turns = [], device = null, appVersion = null, now = Date.now() }) {
  ensureSchema();
  const k = KINDS.includes(kind) && kind !== 'fault' ? kind : 'his_report';
  const said = String(words || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (!said) return null;
  const what = said.slice(0, 120);
  const params = { ':p': k, ':w': what, ':v': hubVersion(), ':t': now, ':k': k, ':h': said, ':turns': JSON.stringify(turns || []),
    ':c': craftId(), ':g': gitCommit(), ':a': appVersion ? String(appVersion).slice(0, 40) : null, ':dev': device ? String(device).slice(0, 80) : null };
  insert(`INSERT INTO fault_reports (part, what, version, detail, first_at, last_at, kind, his_words, turns, craft, git_commit, app_version, device)
          VALUES (:p, :w, :v, '', :t, :t, :k, :h, :turns, :c, :g, :a, :dev)
          ON CONFLICT (part, what, version) DO UPDATE SET times = times + 1, last_at = :t, his_words = :h, turns = :turns,
            craft = :c, git_commit = :g, app_version = COALESCE(:a, app_version), device = COALESCE(:dev, device),
            diagnosis = NULL, diagnosis_model = NULL, diagnosis_at = NULL`, params);
  const row = get('SELECT id FROM fault_reports WHERE part = :p AND what = :w AND version = :v', { ':p': k, ':w': what, ':v': hubVersion() });
  try { prune(); } catch {}
  return row ? row.id : null;
}

/** Change one report's own fields (his-reports.js: merging complaints, the diagnosis). */
export function updateReport(id, fields = {}) {
  ensureSchema();
  const cols = { his_words: 'his_words', turns: 'turns', diagnosis: 'diagnosis', diagnosis_model: 'diagnosis_model',
    diagnosis_at: 'diagnosis_at', last_at: 'last_at', times: 'times', what: 'what',
    fix_state: 'fix_state', fix_summary: 'fix_summary', fix_diff: 'fix_diff', fix_tests: 'fix_tests', fix_at: 'fix_at' };
  const sets = [];
  const params = { ':id': Number(id) };
  for (const [k, v] of Object.entries(fields)) {
    if (!cols[k]) continue;
    sets.push(`${cols[k]} = :${k}`);
    params[`:${k}`] = k === 'turns' ? JSON.stringify(v || []) : v;
  }
  if (sets.length) run(`UPDATE fault_reports SET ${sets.join(', ')} WHERE id = :id`, params);
}

const COLS = `id, part, what, version, detail, first_at, last_at, times, sent_at, kind, his_words, turns, diagnosis,
  diagnosis_model, diagnosis_at, craft, git_commit, app_version, device, fix_state, fix_summary, fix_tests, fix_at`;

function shaped(r) {
  if (!r) return null;
  let turns = [];
  try { turns = r.turns ? JSON.parse(r.turns) : []; } catch {}
  const { git_commit, ...rest } = r;
  return { ...rest, kind: r.kind || 'fault', his_words: r.his_words || null, turns: Array.isArray(turns) ? turns : [],
    diagnosis: r.diagnosis || null, diagnosis_model: r.diagnosis_model || null, craft: r.craft || null,
    commit: git_commit || null, app_version: r.app_version || null, device: r.device || null,
    fix_state: r.fix_state || null, fix_summary: r.fix_summary || null, fix_tests: r.fix_tests || null, fix_at: r.fix_at || null };
}

/** A drafted fix's whole diff (kept out of the list, it can be long). */
export function reportFixDiff(id) {
  ensureSchema();
  return get('SELECT fix_diff FROM fault_reports WHERE id = :id', { ':id': Number(id) })?.fix_diff || null;
}

/** One report, shaped as the list gives it. */
export function getReport(id) {
  ensureSchema();
  return shaped(get(`SELECT ${COLS} FROM fault_reports WHERE id = :id`, { ':id': Number(id) }));
}

/** The newest first, for Memory > Reports. Older apps read the first fields only; the rest is added. */
export function faultReports(limit = 50) {
  ensureSchema();
  return all(`SELECT ${COLS} FROM fault_reports ORDER BY last_at DESC LIMIT :n`,
    { ':n': Math.max(1, Math.min(KEEP * 2, Number(limit) || 50)) }).map(shaped);
}

/** The person removes a report from the list. */
export function dropFault(id) {
  ensureSchema();
  run('DELETE FROM fault_reports WHERE id = :id', { ':id': Number(id) });
}

// More of ΠAN's own faults (task 1092 part one, Dec 2): an error nobody caught on the hub, and a
// code update (a Craft swap) that did not start. Both are kept like any fault: nothing personal
// (plainDetail), one row per fault and build, counted up. Phone crashes come with the phone's own
// last crash (above). Started once from the module, so any import of it turns them on.
let _watching = false;
export function watchFaults({ every = 5 * 60_000 } = {}) {
  if (_watching) return null;
  _watching = true;
  process.on('unhandledRejection', (reason) => {
    // A cancelled request (he spoke again, the phone hung up) is not a fault.
    if (reason?.name === 'AbortError') return;
    noteFault('hub', 'an error nobody caught', `${reason?.name || 'Error'}: ${reason?.message || reason}`);
  });
  let last = null;
  const check = () => {
    try {
      if (last == null) { last = get(`SELECT MAX(id) AS m FROM events`)?.m || 0; return; }
      const rows = all(`SELECT id, data FROM events WHERE id > :id AND event_type = 'craft_swap_aborted' ORDER BY id LIMIT 20`, { ':id': last });
      for (const r of rows) {
        last = Math.max(last, r.id);
        let d = {};
        try { d = JSON.parse(r.data || '{}'); } catch {}
        noteFault('hub', `a code update did not start (${String(d.phase || 'unknown').slice(0, 20)})`, String(d.reason || ''));
      }
    } catch {}
  };
  check();
  setInterval(check, every).unref?.();
  return check;
}
if (!process.env.PAN_NO_FAULT_WATCH) {
  watchFaults();
  // Turns that got slower after a code update are faults too (perf-watch.js, board 454).
  import('./perf-watch.js').then((m) => m.watchPerf()).catch(() => {});
  // A drafted fix for one of them each night, kept for review (forge.js, board 459). Not on dev.
  if (!process.env.PAN_DEV) import('./forge.js').then((m) => m.watchForge()).catch(() => {});
}

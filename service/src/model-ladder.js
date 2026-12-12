// The model upgrade ladder (board 1369, the owner Dec 10, his decision Dec 11: by itself on a
// "still broken", every step logged, the ΠAN project first).
//
// A fix to ΠAN is made by a model: a Sonnet helper the ΠAN thread hands it to, or the thread's own
// Opus. Each try is logged here (model_ladder: project, task, model, rung, what was done). When he
// then reports the same thing again (his-reports.js files it; report-thread.js sends it on) and the
// report means the same as a try from the last LOOK_BACK_MS, that try is marked still_broken and the
// report goes to the thread naming the next rung up: the retry is made by the bigger model, by
// itself, no yes asked. "It works" (outcome fixed) drops the task back to the first rung next time.
// Every step stays in the table, so benches and later training can read which model fixed what.
//
// Rungs per project: setting model_ladder (JSON, { "pan": ["sonnet", "opus"] } by default). The top
// rung repeats: a third try stays on the biggest model. Setting model_ladder_bar: how alike a report
// and a try must be (cosine of their meaning, default 0.6); every match logs its score.
import { run, get, all } from './db.js';

export const DEFAULT_RUNGS = { pan: ['sonnet', 'opus'] };
export const DEFAULT_BAR = 0.6;
export const LOOK_BACK_MS = 3 * 24 * 3600_000;

let ready = false;
function schema() {
  if (ready) return;
  run(`CREATE TABLE IF NOT EXISTS model_ladder (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    project TEXT NOT NULL,
    task TEXT NOT NULL,
    model TEXT NOT NULL,
    rung INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL DEFAULT 'tried',
    outcome_at INTEGER,
    report_id INTEGER,
    score REAL,
    retry_of INTEGER
  )`);
  try { run('CREATE INDEX IF NOT EXISTS idx_model_ladder_project_at ON model_ladder(project, at)'); } catch {}
  ready = true;
}

function setting(key) {
  try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value || ''); } catch { return ''; }
}

/** The rungs for a project (lower case model names, smallest first). */
export function rungsFor(project, raw = setting('model_ladder')) {
  let map = DEFAULT_RUNGS;
  try { const j = JSON.parse(String(raw || '').replace(/^"|"$/g, '').replace(/\\"/g, '"')); if (j && typeof j === 'object') map = { ...DEFAULT_RUNGS, ...j }; } catch {}
  const r = map[String(project || 'pan').toLowerCase()];
  return Array.isArray(r) && r.length ? r.map((m) => String(m).toLowerCase()) : DEFAULT_RUNGS.pan;
}

export function ladderBar(raw = setting('model_ladder_bar')) {
  const n = Number(String(raw || '').replace(/"/g, ''));
  return Number.isFinite(n) && n > 0 && n < 1 ? n : DEFAULT_BAR;
}

/** Pure: the rung after a failed try (the top rung repeats). */
export function nextRung(rung, rungs) {
  return Math.min((Number(rung) || 0) + 1, rungs.length - 1);
}

/** Pure: the rung a new try of a task starts on: one up from its last still_broken try, else the first. */
export function startRung(tries, rungs) {
  const last = (tries || []).filter((t) => t.outcome !== 'tried').sort((a, b) => b.at - a.at)[0];
  if (!last || last.outcome === 'fixed') return 0;
  return nextRung(last.rung, rungs);
}

/** A try of a fix. model: the model that made it; rung is worked out from the task's history when not given. */
export function recordAttempt({ project = 'pan', task, model, summary = '', rung = null, now = Date.now() } = {}) {
  schema();
  const t = String(task || '').trim().slice(0, 200);
  const m = String(model || '').trim().toLowerCase().slice(0, 60);
  if (!t || !m) return { ok: false, error: 'task and model are needed' };
  const rungs = rungsFor(project);
  const tries = all('SELECT * FROM model_ladder WHERE project = :p AND task = :t ORDER BY at DESC LIMIT 20', { ':p': project, ':t': t });
  const r = Number.isInteger(rung) ? rung : Math.max(0, rungs.indexOf(m) >= 0 ? rungs.indexOf(m) : startRung(tries, rungs));
  const res = run(`INSERT INTO model_ladder (at, project, task, model, rung, summary) VALUES (:at, :p, :t, :m, :r, :s)`,
    { ':at': now, ':p': project, ':t': t, ':m': m, ':r': r, ':s': String(summary || '').slice(0, 1000) });
  return { ok: true, id: Number(res?.lastInsertRowid || 0), rung: r, model: m };
}

/** How a try turned out: 'fixed' or 'still_broken'. */
export function markOutcome(id, outcome, { reportId = null, score = null, now = Date.now() } = {}) {
  schema();
  if (!['fixed', 'still_broken'].includes(outcome)) return { ok: false, error: 'outcome is fixed or still_broken' };
  run(`UPDATE model_ladder SET outcome = :o, outcome_at = :t, report_id = COALESCE(:r, report_id), score = COALESCE(:s, score) WHERE id = :id`,
    { ':o': outcome, ':t': now, ':r': reportId, ':s': score, ':id': Number(id) });
  return { ok: true };
}

/** The ladder's log, newest first. */
export function ladderLog({ project = null, limit = 50 } = {}) {
  schema();
  return project
    ? all('SELECT * FROM model_ladder WHERE project = :p ORDER BY at DESC LIMIT :l', { ':p': project, ':l': limit })
    : all('SELECT * FROM model_ladder ORDER BY at DESC LIMIT :l', { ':l': limit });
}

/**
 * Pure: the recent try a report is about, by meaning. tries: rows with a .vec (number[]); reportVec:
 * the report's. Returns { try, score } or null.
 */
export function matchTry(reportVec, tries, { bar = DEFAULT_BAR, cosine } = {}) {
  if (!reportVec || !tries?.length) return null;
  let best = null;
  for (const t of tries) {
    if (!t.vec) continue;
    const s = cosine(reportVec, t.vec);
    if (s >= bar && (!best || s > best.score)) best = { try: t, score: s };
  }
  return best;
}

/** Pure: the line for the thread about a report that matched a try. */
export function retryLine(tr, rungs, score) {
  const next = rungs[nextRung(tr.rung, rungs)];
  const same = next === tr.model;
  return `   Model ladder (board 1369): this looks like the fix for "${tr.task}" (try #${tr.id} by ${tr.model}, ${(score).toFixed(2)} alike) still failing. ` +
    (same ? `That was already the top model: try again on ${next}, yourself, not a helper.`
      : `The retry goes to ${next}, by itself: ${next === rungs[rungs.length - 1] ? 'do it yourself, not a helper' : `hand it to a ${next} helper`}.`) +
    ` Log the new try: POST /api/v1/ladder/attempt {project, task, model, summary}.`;
}

/** Pure: the line for a report that is not a retry: the first rung, a helper when there is a bigger one. */
export function firstLine(rungs) {
  const m = rungs[0];
  return `   Model ladder (board 1369): a first try, on ${m}${rungs.length > 1 ? `: hand the fix to a ${m} helper and check its work` : ''}. Log it: POST /api/v1/ladder/attempt {project, task, model, summary}.`;
}

/**
 * For report-thread.js: each report that means the same as a recent try marks it still_broken and
 * gets a line for the message. vecOf(text) -> number[] | null. Returns Map(report id -> line).
 */
export async function laddersFor(reports, { project = 'pan', vecOf, cosine, now = Date.now() } = {}) {
  schema();
  const out = new Map();
  const rungsNow = rungsFor(project);
  for (const r of reports) out.set(r.id, firstLine(rungsNow));
  const recent = all(`SELECT * FROM model_ladder WHERE project = :p AND at >= :since AND outcome = 'tried' ORDER BY at DESC LIMIT 30`,
    { ':p': project, ':since': now - LOOK_BACK_MS });
  if (!recent.length) return out;
  for (const t of recent) t.vec = await vecOf(`${t.task}. ${t.summary}`);
  const rungs = rungsFor(project);
  const bar = ladderBar();
  for (const r of reports) {
    const v = await vecOf(String(r.his_words || r.what || ''));
    const hit = matchTry(v, recent.filter((t) => t.at < (r.first_at || now)), { bar, cosine });
    console.log(`[model-ladder] report #${r.id}: ${hit ? `matches try #${hit.try.id} (${hit.score.toFixed(2)})` : 'no recent try alike'}`);
    if (!hit) { out.set(r.id, firstLine(rungs)); continue; }
    markOutcome(hit.try.id, 'still_broken', { reportId: r.id, score: hit.score, now });
    hit.try.outcome = 'still_broken';
    out.set(r.id, retryLine(hit.try, rungs, hit.score));
  }
  return out;
}

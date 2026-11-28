// The hub's health in plain terms, for Settings > Diagnostics on the phone (the owner, Nov 28:
// "Diagnostics has no screen"). GET /api/v1/diagnostics (routes/api.js) answers with
// buildDiagnostics(): which Craft runs, the app it offers, uptime, disk, the models loaded now and
// which model does what, speed today per device, steps over their time budget, voice ID, the kept
// turn audio, errors in the last hour and open reports.
//
// Every section runs on its own with its own time limit: one that fails or is slow is left out and
// the rest still answer. The whole answer stays under a second (SECTION_MS). Reading today's turns
// and the turn audio index is cached for a short while, so a screen that refreshes costs little.

import { readFile, readdir, statfs } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { getDataDir } from './platform.js';
import { timingFilesFor, timingFile } from './voice-timing.js';
import { checkSteps, busyCheck, BUDGET_MS, FIRST_WORDS_BUDGET_MS } from './step-budget.js';
import { tierLabel } from './turn-parts.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SECTION_MS = 700;     // each section's limit; they run side by side
const CACHE_MS = 20_000;           // today's turns and the audio index, read again after this
const OLLAMA_MS = 400;
const CARRIER_MS = 300;

const pad = (n) => String(n).padStart(2, '0');
export function localDay(ms) { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function dayStart(ms) { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

// ---- Errors: the hub's own console.error lines since this Craft started, kept in memory. ----
const ERRORS_MAX = 200;
const errors = [];
let watching = false;
export function noteError(text, at = Date.now()) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!t) return;
  errors.push({ at, text: t });
  if (errors.length > ERRORS_MAX) errors.shift();
}
function errText(x) {
  if (x instanceof Error) return x.message;
  if (typeof x === 'string') return x;
  try { return JSON.stringify(x); } catch { return String(x); }
}
/** Keeps a copy of each console.error line (the line still goes to the console as before). */
export function watchErrors() {
  if (watching) return;
  watching = true;
  const orig = console.error;
  console.error = (...a) => {
    try { noteError(a.map(errText).join(' ')); } catch {}
    return orig.apply(console, a);
  };
}
export function errorsSince(since, now = Date.now(), list = errors) {
  const recent = list.filter((e) => e.at >= since && e.at <= now);
  return { errors_last_hour: recent.length, recent_errors: recent.slice(-10).reverse() };
}

// ---- Speed today: pure, from the voice-timing 'steps' rows. ----
function pct(xs, p) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor((v.length - 1) * p))] : null;
}
const benchRow = (r) => !!r?.bench || /-bench$/.test(String(r?.device || ''));

/**
 * Per device, real turns only: [{ device, turns, first_words_p50_ms, first_words_p90_ms,
 * whole_p50_ms, slowest_ms, slowest_part }]. rows are { at, device, steps: [[name, sinceStart,
 * took]] }; whole is reply_done (else the last step); slowest_part is the step that took longest in
 * the slowest turn. Busiest device first.
 */
export function speedSummary(rows = []) {
  const by = new Map();
  for (const r of rows) {
    if (!Array.isArray(r?.steps) || !r.steps.length || benchRow(r)) continue;
    const dev = String(r.device || 'unknown');
    const d = by.get(dev) || { first: [], whole: [], slowest: null };
    by.set(dev, d);
    const first = r.steps.find((s) => s[0] === 'first_words_sent')?.[1];
    const whole = r.steps.find((s) => s[0] === 'reply_done')?.[1] ?? r.steps[r.steps.length - 1][1];
    d.first.push(first);
    d.whole.push(whole);
    if (Number.isFinite(whole) && (!d.slowest || whole > d.slowest.ms)) {
      let part = null;
      for (const [name, , took] of r.steps) if (Number.isFinite(took) && (!part || took > part[1])) part = [name, took];
      d.slowest = { ms: whole, part: part?.[0] || null };
    }
  }
  return [...by.entries()].map(([device, d]) => ({
    device, turns: d.whole.length,
    first_words_p50_ms: pct(d.first, 0.5), first_words_p90_ms: pct(d.first, 0.9),
    whole_p50_ms: pct(d.whole, 0.5),
    slowest_ms: d.slowest?.ms ?? null, slowest_part: d.slowest?.part ?? null,
  })).sort((a, b) => b.turns - a.turns);
}

/** The steps over their budget today, from step-budget.js: [{ step, count, worst_ms, budget_ms }]. */
export function overBudget(rows = [], benchAts = []) {
  const res = checkSteps(rows.filter((r) => !benchRow(r)), busyCheck(benchAts));
  return res.over.map((o) => {
    const budget = o.step === 'first_words_from_start' ? FIRST_WORDS_BUDGET_MS : (o.budget ?? BUDGET_MS[o.step]);
    return { step: o.step, count: o.over, worst_ms: budget + o.worst_over, budget_ms: budget };
  });
}

const AT_RE = /^\{"at":(\d+)/;
/** Today's real steps rows and the bench rows' times, read without blocking. */
export async function readToday(now = Date.now(), dir = getDataDir()) {
  const from = dayStart(now);
  const rows = [];
  const bench = [];
  const files = [...timingFilesFor(now, dir), timingFile(now, true, dir)];
  await Promise.all(files.map(async (p) => {
    if (!existsSync(p)) return;
    const isBenchFile = /bench/.test(p);
    let text = '';
    try { text = await readFile(p, 'utf8'); } catch { return; }
    for (const line of text.split('\n')) {
      const m = AT_RE.exec(line);
      if (!m) continue;
      const at = Number(m[1]);
      if (at < from - 180_000) continue;
      // A bench line only counts for its time (the hub was busy then); never parsed whole.
      if (isBenchFile) { bench.push(at); continue; }
      if (!line.includes('"stage":"steps"') && !line.includes('"bench":true') && !line.includes('-bench"')) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (benchRow(r)) { bench.push(at); continue; }
      if (r.stage === 'steps' && at >= from) rows.push(r);
    }
  }));
  return { rows, bench };
}
// One read shared by the sections that need it, kept CACHE_MS. A read that runs past a section's
// limit still finishes and fills the cache, so the next ask has it.
function cachedRead(fn) {
  let c = null;
  return (now = Date.now()) => {
    if (c && now - c.at < CACHE_MS && localDay(c.at) === localDay(now)) return c.p;
    const p = fn(now);
    c = { at: now, p };
    p.catch(() => { c = null; });
    return p;
  };
}
const todayCached = cachedRead((now) => readToday(now));

// ---- Turn audio: from the index files turn-audio.js writes (no walk over thousands of files). ----
/** { kept_today, total_files, total_gb } from index lines { file: 'YYYY-MM-DD/...', ms }. */
export function audioTotals(lines = [], today = localDay(Date.now())) {
  let kept = 0, files = 0, bytes = 0;
  for (const r of lines) {
    if (!r?.file) continue;
    files++;
    bytes += (Number(r.ms) || 0) * 32 + 44;   // 16 kHz mono 16 bit, and the WAV header
    if (String(r.file).startsWith(`${today}/`)) kept++;
  }
  return { kept_today: kept, total_files: files, total_gb: Math.round((bytes / 1e9) * 100) / 100 };
}
export async function readTurnAudio(now = Date.now(), dir = getDataDir()) {
  const root = join(dir, 'turn-audio');
  let names = [];
  try { names = (await readdir(root)).filter((n) => /^index-\d{4}-\d{2}\.jsonl$/.test(n)); } catch { names = []; }
  const lines = [];
  await Promise.all(names.map(async (n) => {
    let text = '';
    try { text = await readFile(join(root, n), 'utf8'); } catch { return; }
    for (const l of text.split('\n')) {
      if (!l) continue;
      // Only the file and length are needed; never what was said.
      const file = /"file":"([^"]+)"/.exec(l)?.[1];
      const ms = Number(/"ms":(\d+)/.exec(l)?.[1]);
      if (file) lines.push({ file, ms });
    }
  }));
  return audioTotals(lines, localDay(now));
}
const turnAudio = cachedRead((now) => readTurnAudio(now));

// ---- The Craft, the app feed, the disk. ----
let gitCommit = null;
function commitFromGit() {
  if (gitCommit !== null) return Promise.resolve(gitCommit);
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd: join(__dirname, '..'), timeout: 1500, windowsHide: true }, (e, out) => {
      gitCommit = e ? '' : String(out || '').trim();
      resolve(gitCommit);
    });
  });
}
/** The Craft's id, commit and when it went live, from the Carrier's swap history when it has one. */
export function craftFromHistory(history = [], id) {
  const want = String(id ?? '');
  for (const h of history) {   // newest first
    if (h.phase === 'live' && String(h.new_craft_id) === want) return { commit: h.new_commit || null, live_since: h.ts };
    if (h.phase === 'confirmed' && String(h.primary_craft_id) === want) {
      const live = history.find((x) => x.phase === 'live' && String(x.new_craft_id) === want);
      return { commit: h.primary_commit || null, live_since: live?.ts ?? h.ts };
    }
  }
  return null;
}
async function craft() {
  const id = process.env.PAN_CRAFT_ID || null;
  const started = Math.round(Date.now() - process.uptime() * 1000);
  let found = null;
  const port = process.env.PAN_CARRIER_PORT;
  if (id && port) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/carrier/swap-history`, { signal: AbortSignal.timeout(CARRIER_MS) });
      if (r.ok) found = craftFromHistory((await r.json())?.history || [], id);
    } catch {}
  }
  const commit = found?.commit || (await commitFromGit()) || null;
  return { id, commit, live_since: found?.live_since ?? started };
}
async function appFeed() {
  const meta = join(__dirname, '..', '..', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'output-metadata.json');
  const m = JSON.parse(await readFile(meta, 'utf8'));
  const e = (m.elements || [])[0] || {};
  return { versionName: e.versionName ?? null, versionCode: e.versionCode ?? null };
}
async function diskFree() {
  const s = await statfs(getDataDir());
  return Math.round(((s.bavail * s.bsize) / 1e9) * 10) / 10;
}

// ---- Models. ----
/** [{ name, size_gb, until }] from Ollama's /api/ps answer. */
export function loadedModels(ps = {}) {
  return (ps.models || []).map((m) => ({
    name: m.name || m.model || '',
    size_gb: Number.isFinite(m.size) ? Math.round((m.size / 1e9) * 10) / 10 : null,
    until: m.expires_at || null,
  }));
}
async function modelsLoaded() {
  const base = (process.env.PAN_HUB_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const r = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(OLLAMA_MS) });
  if (!r.ok) throw new Error(`ollama ${r.status}`);
  return loadedModels(await r.json());
}

/**
 * What each role uses now, as "Hub: Gemma, tuned" lines: the voice model, its backup, the bigger
 * model (the hub model the voice model hands up to, router.js worldModel / hubBig) and the smart
 * model (smart-model-pick.js). read(key) gives a setting's value. null: nothing set for that role.
 */
export function voicePicks(read, smart) {
  const clean = (v) => String(v || '').replace(/^"|"$/g, '').trim();
  const hubOnly = (v) => { const m = clean(v).replace(/^bench=/, ''); return /^(?:ollama|reader):\S+$/.test(m) && !clean(v).startsWith('bench=') ? m : ''; };
  const voice = clean(read('voice_student_model'));
  const backup = clean(read('voice_student_backup'));
  const hubPaths = clean(read('voice_hub_paths')).toLowerCase() === 'all';
  const bigger = (hubPaths && hubOnly(read('voice_hub_paths_model'))) || hubOnly(read('voice_world_model'));
  const label = (id) => (id ? tierLabel(id) : null);
  return { voice: label(voice), backup: label(backup), bigger: label(bigger), smart: label(clean(smart)) };
}
async function picks() {
  const { get } = await import('./db.js');
  const { smartModel } = await import('./smart-model-pick.js');
  const read = (key) => { try { return get(`SELECT value FROM settings WHERE key = '${key}'`)?.value || ''; } catch { return ''; } };
  return voicePicks(read, smartModel());
}

async function voiceId() {
  const v = await import('./voice-id.js');
  const s = v.profileState();
  return { devices: (s.devices || []).map((d) => ({ device: d.device, lines: d.turns, ready: !!d.ready })) };
}
async function reportsOpen() {
  const { faultReports } = await import('./fault-reports.js');
  return faultReports(1000).filter((r) => !r.sent_at).length;
}

// ---- The whole answer. ----
function limited(p, ms) {
  let timer;
  return Promise.race([
    Promise.resolve().then(p),
    new Promise((_, no) => { timer = setTimeout(() => no(new Error('slow')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Every section side by side; a section that throws or runs past its limit is left out. */
export async function buildDiagnostics({ now = Date.now(), ms = SECTION_MS } = {}) {
  const out = { ok: true };
  const sections = {
    craft,
    app_feed: appFeed,
    uptime_s: async () => Math.round(process.uptime()),
    disk_free_gb: diskFree,
    models_loaded: modelsLoaded,
    voice_picks: picks,
    speed_today: async () => speedSummary((await todayCached(now)).rows),
    over_budget_today: async () => { const t = await todayCached(now); return overBudget(t.rows, t.bench); },
    voice_id: voiceId,
    turn_audio: () => turnAudio(now),
    errors: async () => (watching ? errorsSince(now - 3600_000, now) : undefined),
    reports_open: reportsOpen,
  };
  const names = Object.keys(sections);
  const got = await Promise.allSettled(names.map((n) => limited(sections[n], ms)));
  names.forEach((n, i) => {
    const g = got[i];
    if (g.status !== 'fulfilled' || g.value === undefined) return;
    if (n === 'errors') Object.assign(out, g.value);
    else out[n] = g.value;
  });
  return out;
}

watchErrors();

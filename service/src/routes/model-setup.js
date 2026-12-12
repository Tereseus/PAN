// What models this computer should have, which of them are here, and pointing PAN at them.
// For PAN Setup (installer/windows/pan-setup.ps1 -Voice) and for a settings screen later.
// The rules are in model-set.js; this file only reads Ollama and the settings table.
//
// Mounted at /api/v1/setup/models after the login check. Owner only: it changes which
// model answers.

import os from 'os';
import { Router } from 'express';
import { all, run } from '../db.js';
import { loadModelSet, pickSet, wanted, settingsForModels } from '../model-set.js';
import { installInfo } from '../platform.js';

const router = Router();

function ownerOnly(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  next();
}

/** The model names Ollama on this computer lists. null when Ollama does not answer. */
async function ollamaModels(url) {
  try {
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const body = await r.json();
    return (body.models || []).map((m) => m.name);
  } catch {
    return null;
  }
}

function savedSettings(keys) {
  const out = {};
  for (const row of all('SELECT key, value FROM settings')) {
    if (keys.includes(row.key)) out[row.key] = row.value;
  }
  return out;
}

/** The llama.cpp llama-server PAN Setup put in this install (install.json llamaServer), or ''. */
function setupServerExe() {
  const exe = String(installInfo().llamaServer || '');
  return exe && existsSync(exe) ? exe : '';
}

const KEYS = ['ollama_url', 'model_server_exe', 'hub_model_server', 'ai_model', 'ai_fallback_chain_voice', 'job_models', 'routing_local_model', 'guardian_model',
  'sensitivity_model', 'c2d_local_model', 'embedding_model', 'embedding_dim', 'photo_reader', 'voice_student_model',
  'voice_world_model', 'voice_world_questions', 'voice_hub_paths'];

router.get('/', ownerOnly, async (req, res) => {
  const modelSet = loadModelSet();
  const ramGB = Math.round(os.totalmem() / 2 ** 30 * 10) / 10;
  const set = pickSet(ramGB);
  const have = await ollamaModels(modelSet.ollama.url);
  const plan = settingsForModels(modelSet, have || [], savedSettings(KEYS), { serverExe: setupServerExe() });
  res.json({
    ok: true, ramGB, set, ollama: have !== null, have: have || [],
    wanted: wanted(modelSet, set).map((m) => ({ role: m.role, name: m.name, from: m.from, gb: m.gb, what: m.what, licence: m.licence })),
    missing: plan.missing, voice: plan.voice, toSet: plan.set,
  });
});

router.post('/apply', ownerOnly, async (req, res) => {
  const modelSet = loadModelSet();
  const have = await ollamaModels(modelSet.ollama.url);
  if (have === null) return res.status(503).json({ error: 'Ollama is not answering on this computer' });
  const plan = settingsForModels(modelSet, have, savedSettings(KEYS), { serverExe: setupServerExe() });
  for (const [key, value] of Object.entries(plan.set)) {
    run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (:key, :val, datetime('now','localtime'))", { ':key': key, ':val': value });
  }
  console.log(`[Models] pointed PAN at the models here: ${Object.keys(plan.set).join(', ') || 'nothing new'}`);
  // The voice reader, the photo reader and the hub model server are picked when ΠAN starts
  // (steward.js), so a caller that set one has to restart ΠAN's Craft (POST /api/carrier/swap).
  const restart = ['voice_student_model', 'photo_reader', 'hub_model_server', 'model_server_exe'].some((k) => k in plan.set);
  res.json({ ok: true, set: plan.set, missing: plan.missing, voice: plan.voice, restart });
});

// THE CARDS (task 1131, the owner Nov 28): Settings > How ΠAN works on the app. What runs on the hub
// now, its bench line, and his own average speed per step from his real turns (tiers.js).
// GET /api/v1/setup/models/tiers -> { ok, speeds: { phone, hub, smart }, breakdown, hub: { rows }, test }
router.get('/tiers', ownerOnly, async (req, res) => {
  try {
    const { tierSpeeds, timingLines, hubRows, turnBreakdown } = await import('../tiers.js');
    const { timingFilesFor } = await import('../voice-timing.js');
    const { getModelForCaller } = await import('../llm.js');
    const now = Date.now();
    const files = [...timingFilesFor(now), ...timingFilesFor(now - 14 * 86_400_000)];
    const lines = timingLines(files);
    const speeds = tierSpeeds(lines, now);
    const s = savedSettings(KEYS);
    const plain = (k) => String(s[k] ?? '').replace(/^"|"$/g, '').trim();
    // breakdown: where his turns' time goes per model (board 1065; the PAN Models page shows it).
    // What each changeable line can be: the models on this hub (the same list as /voice/picks).
    const { pickChoices } = await import('../voice-picks.js');
    const have = await ollamaModels(plain('ollama_url') || 'http://127.0.0.1:11434');
    const choices = have ? pickChoices(have) : {};
    res.json({ ok: true, speeds, breakdown: turnBreakdown(lines, now), hub: { rows: hubRows(plain, (c) => getModelForCaller(c), { choices }) }, test: tierTest });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// The hub card's Test: three made-up questions through this hub's own turn path as bench turns
// (nothing kept), after he has been quiet 90 s. Runs in the background; GET reads how it is going.
// POST /api/v1/setup/models/tiers/test { tier: 'hub' } -> { ok, test } (409 while one runs)
// GET  /api/v1/setup/models/tiers/test -> { ok, test: { running, waiting, done, of, avg_ms, at } }
let tierTest = null;
/** The hub test now, for the Running now card (routes/jobs-running.js). */
export function hubTestNow() { return tierTest; }
router.post('/tiers/test', ownerOnly, async (req, res) => {
  if (String(req.body?.tier || 'hub') !== 'hub') return res.status(400).json({ ok: false, error: 'only the hub has this test; the smart model has its own' });
  if (tierTest?.running) return res.status(409).json({ ok: false, test: tierTest });
  const { TEST_LINES } = await import('../tiers.js');
  const base = `http://127.0.0.1:${req.socket.localPort}`;
  const t = tierTest = { running: true, waiting: false, done: 0, of: TEST_LINES.length, avg_ms: null, at: Date.now() };
  res.json({ ok: true, test: t });
  const firsts = [];
  try {
    for (const text of TEST_LINES) {
      while (Date.now() - (globalThis.__panLastVoiceAt || 0) < 90_000) { t.waiting = true; await new Promise((r) => setTimeout(r, 15_000)); }
      t.waiting = false;
      const t0 = Date.now();
      let first = null;
      try {
        const r = await fetch(`${base}/api/v1/query/stream`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Name': 'tiers' },
          body: JSON.stringify({ text, bench: true }), signal: AbortSignal.timeout(60_000),
        });
        const dec = new TextDecoder();
        for await (const part of r.body) {
          if (first == null && /"type":"chunk"/.test(dec.decode(part, { stream: true }))) first = Date.now() - t0;
        }
      } catch (e) { console.warn(`[tiers test] ${e.message}`); }
      if (first != null) firsts.push(first);
      t.done++;
    }
  } finally {
    t.avg_ms = firsts.length ? Math.round(firsts.reduce((a, b) => a + b, 0) / firsts.length) : null;
    t.running = false; t.waiting = false; t.at = Date.now();
    console.log(`[tiers test] hub: ${firsts.length} of ${t.of} answered, first word ${t.avg_ms} ms on average`);
  }
});
router.get('/tiers/test', ownerOnly, (req, res) => res.json({ ok: true, test: tierTest }));

// Before a Talks or Answers model changes (board 1132, Dec 11): the same made-up lines run on this
// hub's own turn path as bench turns twice, once on what runs now and once on the candidate (setting
// <key>_bench, which only benchmark devices read: router.js worldModel, studentModels), then the
// candidate setting is cleared. The app shows both and asks before it changes anything. Waits while
// he talks, as the hub test does. Nothing is kept.
// POST /api/v1/setup/models/tiers/try { key, model } -> { ok, trial } (409 while one runs)
// GET  /api/v1/setup/models/tiers/try -> { ok, trial: { running, waiting, key, model, done, of, now, candidate, at } }
const TRY_KEYS = ['voice_world_model', 'voice_student_model'];
let trial = null;
async function trialRun(base, t) {
  const { TRY_LINES, trialResult } = await import('../tiers.js');
  const firsts = [];
  for (const text of TRY_LINES) {
    while (Date.now() - (globalThis.__panLastVoiceAt || 0) < 90_000) { t.waiting = true; await new Promise((r) => setTimeout(r, 15_000)); }
    t.waiting = false;
    const t0 = Date.now();
    let first = null;
    try {
      const r = await fetch(`${base}/api/v1/query/stream`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Name': 'tiers' },
        body: JSON.stringify({ text, bench: true, device_id: 'tiers-bench' }), signal: AbortSignal.timeout(60_000),
      });
      const dec = new TextDecoder();
      for await (const part of r.body) {
        if (first == null && /"type":"chunk","text":"[^"]/.test(dec.decode(part, { stream: true }))) first = Date.now() - t0;
      }
    } catch (e) { console.warn(`[tiers try] ${e.message}`); }
    firsts.push(first);
    t.done++;
  }
  return trialResult(firsts, TRY_LINES.length);
}
router.post('/tiers/try', ownerOnly, async (req, res) => {
  const key = String(req.body?.key || '');
  const model = String(req.body?.model || '').trim();
  if (!TRY_KEYS.includes(key)) return res.status(400).json({ ok: false, error: 'only Talks and Answers can be tried first' });
  if (!/^(?:ollama|reader):\S+$/.test(model)) return res.status(400).json({ ok: false, error: 'not a hub model' });
  if (trial?.running || tierTest?.running) return res.status(409).json({ ok: false, trial });
  const base = `http://127.0.0.1:${req.socket.localPort}`;
  const { TRY_LINES } = await import('../tiers.js');
  const t = trial = { running: true, waiting: false, key, model, done: 0, of: 2 * TRY_LINES.length, now: null, candidate: null, at: Date.now() };
  res.json({ ok: true, trial: t });
  const benchKey = `${key}_bench`;
  try {
    run("INSERT OR REPLACE INTO settings (key, value) VALUES (:k, '')", { ':k': benchKey });
    t.now = await trialRun(base, t);
    run("INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)", { ':k': benchKey, ':v': model });
    t.candidate = await trialRun(base, t);
  } catch (e) {
    t.error = e.message;
  } finally {
    try { run("INSERT OR REPLACE INTO settings (key, value) VALUES (:k, '')", { ':k': benchKey }); } catch {}
    t.running = false; t.waiting = false; t.at = Date.now();
    console.log(`[tiers try] ${key} ${model}: now ${JSON.stringify(t.now)}, candidate ${JSON.stringify(t.candidate)}`);
  }
});
router.get('/tiers/try', ownerOnly, (req, res) => res.json({ ok: true, trial }));

export default router;

// ── The phone's own small model (board 1153, Dec 2) ─────────────────────────────────────────────
// A tiny model the phone runs for its own actions (light, timer, alarm, music, directions, a message)
// when the hub cannot be reached. The phone fetches it from here once, while it can. Which one is
// setting `phone_actions_model` (a folder name under <data>/phone-models); its files are listed with
// their size and sha256 so the phone can check what it got.
import { createHash } from 'crypto';
import { existsSync, readdirSync, statSync, createReadStream } from 'fs';
import { join } from 'path';
import { getDataDir } from '../platform.js';

const PHONE_FILES = /^[\w.-]+\.(?:onnx|data|json)$/;
const shaKept = new Map();   // path + mtime -> sha256

function phoneModelDir() {
  const row = all("SELECT value FROM settings WHERE key = 'phone_actions_model'")[0];
  const name = row ? String(row.value).replace(/^"|"$/g, '').trim() : '';
  if (!/^[\w.-]+$/.test(name)) return null;
  const dir = join(getDataDir(), 'phone-models', name);
  return existsSync(dir) ? { name, dir } : null;
}

function sha256(path) {
  const st = statSync(path);
  const k = `${path}:${st.mtimeMs}`;
  if (shaKept.has(k)) return Promise.resolve(shaKept.get(k));
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (d) => h.update(d)).on('error', reject).on('end', () => { const v = h.digest('hex'); shaKept.set(k, v); resolve(v); });
  });
}

router.get('/phone', ownerOnly, async (req, res) => {
  const m = phoneModelDir();
  if (!m) return res.json({ ok: true, model: null });
  const files = [];
  for (const f of readdirSync(m.dir).filter((x) => PHONE_FILES.test(x)).sort()) {
    const p = join(m.dir, f);
    files.push({ name: f, size: statSync(p).size, sha256: await sha256(p) });
  }
  res.json({ ok: true, model: m.name, files });
});

router.get('/phone/:file', ownerOnly, (req, res) => {
  const m = phoneModelDir();
  const f = String(req.params.file || '');
  if (!m || !PHONE_FILES.test(f) || !existsSync(join(m.dir, f))) return res.status(404).json({ error: 'no such file' });
  res.sendFile(join(m.dir, f));
});

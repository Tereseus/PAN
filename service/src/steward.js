// PAN Steward — Service Orchestrator & Health Manager
//
// Steward is the supervisor for ALL PAN background services.
// It owns: boot order, health checks, model requirements, service lifecycle,
// zombie cleanup, and Atlas data feed.
//
// Every service declares:
//   - What model tier it needs (none, local, reasoning, interactive)
//   - Minimum model size to function correctly
//   - What it's currently configured to use
//   - Boot order and dependencies
//   - Health check method
//   - Run interval
//
// Atlas reads from Steward's registry to render the service graph.

import { get, all, run, insert, getOllamaUrl, getConfiguredOllamaUrl } from './db.js';
import { READER_PORT } from './voice-reader.js';
import { HUB_LLM_PORT, HUB_BG_PORT, hubLlmModel } from './hub-llm.js';
import { slotDir, slotFile, serverProps, restoreSlot } from './slot-keep.js';
import { keepResident } from './keep-resident.js';
import { PHOTO_READER_PORT, modelFiles, photoReaderArgs } from './photo-reader.js';
import { wantPort } from './want-shadow.js';
import { PROFILE } from './profiles.js';
import { sendToClient } from './client-manager.js';
import { startClassifier, stopClassifier } from './classifier.js';
import { startIntuition, stopIntuition } from './intuition.js';
import { startScout, stopScout } from './scout.js';
import { startDream, stopDream } from './dream.js';
import { startAutoDev, stopAutoDev } from './autodev.js';
import { startStackScanner, stopStackScanner } from './stack-scanner.js';
import { startOrchestrator, stopOrchestrator } from './orchestrator.js';
import { consolidate as consolidateMemory } from './memory/consolidation.js';
import { startThingsWatch, stopThingsWatch } from './memory/things.js';
import { startProjectsWatch } from './projects.js';
import { evolve as runEvolution } from './evolution/engine.js';
import { listSessions, sendToSession, broadcastToSession, broadcastNotification, getProcessRegistry, pipeResetAdapter } from './terminal-bridge.js';
import { createAlert } from './routes/dashboard.js';
import { hostname } from 'os';
import http from 'http';
import { spawn, execSync, execFile } from 'child_process';
import { promisify } from 'util';
const execFileAsync = promisify(execFile);

// Tiny native-http GET — used for service health probes that don't want
// the fetch/undici cost. Resolves the response body as a string, rejects
// on any error or timeout. Used by the whisper port-health check during
// Craft swap (zero-downtime reuse path).
function httpGet(url, { timeout = 2000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => { req.destroy(new Error('timeout')); });
  });
}

// ΠAN's own model servers (voice reader :7786, photo reader :7787, hub model :7788). On Nov 29 a swap
// found all three slow to answer /health within 2 s, started fresh copies, and Windows let each new
// copy take the same port while the old one lived on: three dead copies (from Nov 10, 22 and 28) held
// memory until 34 GB sat in the page file and the hub model took 19 to 44 s to say a word (Nov 30).
// So: ask twice, with more time, before calling one dead, and end whatever runs on the port first.
function readerHealth(port) {
  const ask = () => httpGet(`http://127.0.0.1:${port}/health`, { timeout: 5000 });
  return ask().catch(() => new Promise((r) => setTimeout(r, 3000)).then(ask));
}
async function endReadersOnPort(port) {
  if (process.platform !== 'win32') return;
  const ps = `Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.CommandLine -like '*--port ${port} *' } | ForEach-Object { $_.ProcessId }`;
  const psFile = join(process.env.TEMP || process.env.TMP || 'C:\\Windows\\Temp', `pan-end-port-${port}.ps1`);
  try {
    writeFileSync(psFile, ps);
    const out = await runPowerShellFile(psFile, 15000);
    for (const pid of String(out || '').split(/\s+/).filter((x) => /^\d+$/.test(x))) {
      try {
        await execFileAsync('taskkill', ['/F', '/PID', pid], { windowsHide: true, timeout: 5000, killSignal: 'SIGKILL' });
        console.log(`[Steward] Ended the old model server on :${port} (pid ${pid}) before starting a new one`);
      } catch (e) { console.warn(`[Steward] Could not end pid ${pid} on :${port}: ${e.message}`); }
    }
  } catch (e) { console.warn(`[Steward] endReadersOnPort ${port}: ${e.message}`); }
}

// Run a PowerShell script with a hard wall-clock timeout that ACTUALLY kills
// the process. execSync's `timeout` option is unreliable on Windows when
// PowerShell stalls in COM init (observed 180+ second hangs during heavy
// load). This wrapper guarantees: (a) async — never blocks the event loop;
// (b) hard timer always resolves the promise, even if SIGKILL is ignored.
// Returns the stdout string, or null on any failure / timeout.
function runPowerShellFile(psFile, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    let proc;
    const finish = (val) => { if (done) return; done = true; try { proc?.kill('SIGKILL'); } catch {} resolve(val); };
    try {
      proc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile], {
        windowsHide: true, shell: false,
      });
      const chunks = [];
      let bytes = 0;
      const MAX = 8 * 1024 * 1024;
      proc.stdout.on('data', (c) => {
        bytes += c.length;
        if (bytes > MAX) { finish(null); return; }
        chunks.push(c);
      });
      proc.on('error', () => finish(null));
      proc.on('close', (code) => {
        finish(code === 0 && chunks.length ? Buffer.concat(chunks).toString('utf-8').trim() : null);
      });
      proc.stdin?.end();
      setTimeout(() => finish(null), timeoutMs);
    } catch {
      finish(null);
    }
  });
}
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync, existsSync, openSync } from 'fs';
import { IS_USER_MODE, IS_SERVICE_MODE } from './mode.js';
import { getDataDir, installInfo } from './platform.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// The interpreter's local translator: translate-server.py on TRANSLATE_PORT, which router.js calls
// (translate-local.js). Its venv and model live next to the data folder, like the speech models;
// a machine without them has no translator service at all, so the steward does not loop
// STARTING -> DOWN on it (#470). Only models whose licence allows commercial use (NLLB-200 was
// removed on 2026-11-03 for its non-commercial one). The engine is the model folder named by the
// `translate_model` setting ("none" turns it off), else the first installed of TRANSLATE_MODELS,
// best first by the hub bench. A folder counts once its model.bin is complete (no .part files
// beside it), so a download in progress is never loaded.
const PAN_LOCAL = dirname(getDataDir());
const ON_WINDOWS = process.platform === 'win32';
const TRANSLATE_PY = ON_WINDOWS
  ? join(PAN_LOCAL, 'translate', 'venv', 'Scripts', 'python.exe')
  : join(PAN_LOCAL, 'translate', 'venv', 'bin', 'python');
const TRANSLATE_SERVER = join(__dirname, 'translate-server.py');
const TRANSLATE_MODELS = ['madlad400-3b-mt-ct2-int8', 'm2m100-418m-ct2-int8'];
function pickTranslateModel() {
  let name = null;
  try { name = String(get("SELECT value FROM settings WHERE key = 'translate_model'")?.value || '').replace(/^"|"$/g, '').trim() || null; } catch {}
  if (name === 'none') return null;
  for (const n of name ? [name] : TRANSLATE_MODELS) {
    const dir = join(PAN_LOCAL, 'models', n);
    if (existsSync(join(dir, 'model.bin')) && !existsSync(join(dir, 'model.bin.part0'))) return dir;
  }
  return null;
}
const TRANSLATE_MODEL = pickTranslateModel();
const TRANSLATE_READY = !!TRANSLATE_MODEL && existsSync(TRANSLATE_PY) && existsSync(TRANSLATE_SERVER);
const TRANSLATE_PORT = 7784;

// The voice reader (voice-reader.js): the model named "reader:<ollama model>" in a voice_student
// setting, run on this machine's CPU by the llama-server Ollama ships, from the file Ollama holds.
// --swa-full is why this exists: without it nothing a prompt shares with the last one is reused.
// A machine with no such setting or no Ollama has no reader service, like the translator above.
// Where that Ollama is: the program PAN Setup wrote to install.json ("ollama"), else on Windows
// the per user install under %LOCALAPPDATA%/Programs/Ollama, on Linux the copy Setup put in the install
// folder or the person's own system wide Ollama. Never worked out from the install folder's
// parent: an install can live anywhere.
function ollamaServerCandidates() {
  const exeName = ON_WINDOWS ? 'llama-server.exe' : 'llama-server';
  const out = [];
  const ollama = String(installInfo().ollama || '');
  if (ollama) {
    // Windows: <dir>/ollama.exe, lib beside it. Linux: <dir>/bin/ollama, lib one level up.
    out.push(join(dirname(ollama), 'lib', 'ollama', exeName), join(dirname(dirname(ollama)), 'lib', 'ollama', exeName));
  }
  if (ON_WINDOWS) {
    if (process.env.LOCALAPPDATA) out.push(join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'lib', 'ollama', exeName));
  } else {
    out.push(join(PAN_LOCAL, 'ollama', 'lib', 'ollama', exeName), '/usr/local/lib/ollama/llama-server', '/usr/lib/ollama/llama-server');
  }
  return out;
}
const READER_EXE = (() => {
  const all = ollamaServerCandidates();
  return all.find((f) => existsSync(f)) || all[0] || '';
})();
// Which llama-server runs the voice reader and the hub model (board 1174). Setting
// model_server_exe = the path of another llama-server (llama.cpp's own build); unset, or a path
// that is not there, keeps the copy Ollama ships. Why: on the hub (Nov 30) Ollama's copy read a
// question's new text at 141 to 153 tokens a second with 2,200 in the cache, and llama.cpp b12284
// read the same at 353 to 396 (a cold 500 tokens: 200 against 556); writing the same, 20 a second.
// Read at each launch, so a new path takes effect when the running server is ended.
export function modelServerExe() {
  try {
    const raw = String(get("SELECT value FROM settings WHERE key = 'model_server_exe'")?.value || '').trim();
    let v = raw;
    try { const j = JSON.parse(raw); if (typeof j === 'string') v = j; } catch {}
    v = v.trim();
    // Only a llama-server: a setting must not be a way to start any program on the hub.
    if (v && /(^|[\\/])llama-server(\.exe)?$/i.test(v) && existsSync(v)) return v;
  } catch {}
  return READER_EXE;
}
// After a launch: wait for the server to answer, then put back its saved voice slot (slot-keep.js,
// board 1173), so the first turn does not read the whole fixed block cold.
async function restoreWhenUp(port, name) {
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    try { if (JSON.parse(await readerHealth(port) || '{}').status === 'ok') break; } catch {}
    await new Promise((r) => setTimeout(r, 3000));
  }
  try { const p = await serverProps(port); if (p.model) await restoreSlot(port, slotFile(name, p.model, p.build)); } catch {}
}
function pickReaderModel() {
  for (const key of ['voice_student_model', 'voice_student_backup']) {
    try {
      const m = String(get(`SELECT value FROM settings WHERE key = '${key}'`)?.value || '').replace(/^"|"$/g, '').trim();
      if (m.startsWith('reader:')) return m.slice('reader:'.length);
    } catch {}
  }
  return null;
}
const READER_MODEL = pickReaderModel();
// Ready when the server that will run it is there (modelServerExe: llama.cpp's own build, else Ollama's copy).
const READER_READY = !!READER_MODEL && existsSync(modelServerExe());
// The hub's bigger model on its own server (hub-llm.js): only with hub_model_server = "on".
const HUB_LLM_MODEL = (() => { try { return hubLlmModel(); } catch { return null; } })();
const HUB_LLM_READY = !!HUB_LLM_MODEL && existsSync(modelServerExe());

// The photo reader (photo-reader.js): the Ollama model named in the photo_reader setting
// ("moondream:latest" on the hub), run by the same llama-server on this machine's graphics chip
// through the Vulkan backend Ollama ships beside it. No setting, no service. With no usable chip
// the backend stays on the CPU: it still answers, just no sooner than Ollama.
const VULKAN_BACKEND = join(dirname(READER_EXE), 'vulkan', ON_WINDOWS ? 'ggml-vulkan.dll' : 'libggml-vulkan.so');
function pickPhotoReaderModel() {
  try {
    return String(get(`SELECT value FROM settings WHERE key = 'photo_reader'`)?.value || '').replace(/^"|"$/g, '').trim() || null;
  } catch {
    return null;
  }
}
const PHOTO_READER_MODEL = pickPhotoReaderModel();
const PHOTO_READER_READY = !!PHOTO_READER_MODEL && existsSync(READER_EXE) && existsSync(VULKAN_BACKEND);

// Detached and unref'd, like whisper-server.py, so it outlives Craft swaps; a running one is
// reused. startFn ran twice in the same second after a swap and two copies loaded, so a launch
// waits a minute for the last one to come up; a copy that still races fails to bind and exits.
let _translatorLaunchedAt = 0;
function startTranslator() {
  const launch = () => {
    if (Date.now() - _translatorLaunchedAt < 60_000) return;
    _translatorLaunchedAt = Date.now();
    let log = 'ignore';
    try { log = openSync(join(PAN_LOCAL, 'logs', 'translate.log'), 'a'); } catch {}
    try {
      // 8 threads: MADLAD's median line went 1.3 s -> 1.0 s from 4 (hub bench, 2026-11-04).
      spawn(TRANSLATE_PY, [TRANSLATE_SERVER, '--model', TRANSLATE_MODEL, '--port', String(TRANSLATE_PORT), '--threads', '8'], {
        detached: true,
        stdio: ['ignore', log, log],
        windowsHide: true,
      }).unref();
      console.log('[Steward] Launched the translator');
    } catch (err) {
      console.error('[Steward] Failed to launch the translator:', err.message);
    }
  };
  httpGet(`http://127.0.0.1:${TRANSLATE_PORT}/`, { timeout: 2000 }).then((body) => {
    try {
      if (JSON.parse(body || '{}').status === 'ok') {
        console.log(`[Steward] Translator already serving on :${TRANSLATE_PORT} — reusing`);
        return;
      }
    } catch {}
    launch();
  }).catch(() => launch());
}

// Like the translator: detached, reused when already running, one launch a minute. A new model
// only loads once the running reader is ended.
let _readerLaunchedAt = 0;
// The reader's model file, as Ollama holds it; '' when it cannot tell.
async function readerModelFile() {
  try {
    const r = await fetch(`${getConfiguredOllamaUrl()}/api/show`, { method: 'POST', body: JSON.stringify({ model: READER_MODEL }), signal: AbortSignal.timeout(5000) });
    const file = (await r.json()).modelfile?.match(/^FROM (.+)$/m)?.[1]?.trim();
    return file && existsSync(file) ? file : '';
  } catch { return ''; }
}
// Board 1255: Windows never trims the reader below its model's size (keep-resident.js), on every
// launch and on every Craft start that finds it already serving. Waits for it to answer first.
async function readerResident(file) {
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    try { if (JSON.parse(await readerHealth(READER_PORT) || '{}').status === 'ok') break; } catch {}
    await new Promise((r) => setTimeout(r, 3000));
  }
  const f = file || await readerModelFile();
  if (f) await keepResident(READER_PORT, f, { label: 'voice reader' });
}
function startVoiceReader() {
  const launch = async () => {
    if (Date.now() - _readerLaunchedAt < 60_000) return;
    _readerLaunchedAt = Date.now();
    let log = 'ignore';
    try { log = openSync(join(PAN_LOCAL, 'logs', 'voice-reader.log'), 'a'); } catch {}
    try {
      const r = await fetch(`${getConfiguredOllamaUrl()}/api/show`, { method: 'POST', body: JSON.stringify({ model: READER_MODEL }), signal: AbortSignal.timeout(5000) });
      const file = (await r.json()).modelfile?.match(/^FROM (.+)$/m)?.[1]?.trim();
      if (!file || !existsSync(file)) throw new Error(`no model file for ${READER_MODEL}`);
      // 8 threads: one per core. --prio 1 is AboveNormal, what Ollama gives its own runners.
      await endReadersOnPort(READER_PORT);
      spawn(modelServerExe(), ['--model', file, '--port', String(READER_PORT), '--host', '127.0.0.1', '-c', '4096', '-t', '8', '-ngl', '0', '-np', '1',
        '--swa-full', '-cms', '8', '--cache-ram', '256', '--prio', '1', '--no-webui', '-lv', '2', '--slot-save-path', slotDir()], {
        detached: true,
        stdio: ['ignore', log, log],
        windowsHide: true,
      }).unref();
      console.log(`[Steward] Launched the voice reader (${READER_MODEL}) with ${modelServerExe()}`);
      restoreWhenUp(READER_PORT, 'reader').then(() => readerResident(file)).catch(() => {});
    } catch (err) {
      console.error('[Steward] Failed to launch the voice reader:', err.message);
    }
  };
  readerHealth(READER_PORT).then((body) => {
    try {
      if (JSON.parse(body || '{}').status === 'ok') {
        console.log(`[Steward] Voice reader already serving on :${READER_PORT} — reusing`);
        readerResident('').catch(() => {});
        return;
      }
    } catch {}
    launch();
  }).catch(() => launch());
}

// The hub's bigger model on ΠAN's own llama-server (hub-llm.js), like the voice reader: Ollama read
// its whole prompt again every turn (about 3 s, Nov 28). Setting hub_model_server = "on". Detached,
// reused when already running, one launch a minute. The model file is the one Ollama holds, so the
// two share it on disk and in the page cache.
// Two servers on the same model file, one slot each (Nov 30, board 1174): :7788 for his voice turns
// (8 threads, AboveNormal, its slot saved to disk, slot-keep.js) and :7789 for the background jobs
// on the same model (4 threads, Normal). Until then one server had two slots, and on the hub a
// server with two slots read every prompt about 2.7 times slower than one with one slot, even with
// the other slot idle: 131 against 344 to 353 tokens a second (2,200 cached, 172 new), a cold 500
// tokens 179 against 509 (llama.cpp b12284 and Ollama's copy alike). Both map the same file, so the
// weights are in memory once (a second server cost no measurable free memory).
// Google's drafter for Gemma 4 E2B on the voice server (board 1170): setting hub_draft_model = the
// path of its GGUF (google/gemma-4-E2B-it-assistant, Apache 2.0, converted with llama.cpp b12284).
// It guesses one token ahead and Gemma checks it in the same pass. Hub, Nov 30, 21 made-up prompts:
// writing 24.0 to 32.7 tokens a second in English (63% of guesses kept), 23.7 to 30.1 in Japanese
// (54%), 23.5 to 26.1 in Greek (34%); two ahead was no better (Greek 24.0). The drafter server will
// not start with --swa-full, and llama.cpp b12284 keeps the prompt start without it (restore points,
// --ctx-checkpoints): 2,209 of 2,383 tokens came from the cache, reads 344 to 361 a second. Needs a
// llama-server that knows draft-mtp (model_server_exe); unset or missing file: no drafter.
function hubDraftModel() {
  try {
    const raw = String(get("SELECT value FROM settings WHERE key = 'hub_draft_model'")?.value || '').trim();
    let v = raw;
    try { const j = JSON.parse(raw); if (typeof j === 'string') v = j; } catch {}
    v = v.trim();
    if (v && /\.gguf$/i.test(v) && existsSync(v) && modelServerExe() !== READER_EXE) return v;
  } catch {}
  return null;
}
const draftArgs = (file) => ['--model-draft', file, '--spec-type', 'draft-mtp', '--spec-draft-n-max', '1'];
const HUB_SERVERS = {
  voice: { port: HUB_LLM_PORT, log: 'hub-llm.log', label: 'hub model server',
    args: ['-c', '6144', '-t', '8', '-np', '1', '--prio', '1'], restore: true },
  background: { port: HUB_BG_PORT, log: 'hub-llm-bg.log', label: 'hub background model server',
    args: ['-c', '6144', '-t', '4', '-np', '1', '--prio', '0'], restore: false },
};
const _hubLaunchedAt = {};
function startHubServer(kind) {
  const srv = HUB_SERVERS[kind];
  const launch = async () => {
    if (Date.now() - (_hubLaunchedAt[kind] || 0) < 60_000) return;
    _hubLaunchedAt[kind] = Date.now();
    let log = 'ignore';
    try { log = openSync(join(PAN_LOCAL, 'logs', srv.log), 'a'); } catch {}
    try {
      const r = await fetch(`${getConfiguredOllamaUrl()}/api/show`, { method: 'POST', body: JSON.stringify({ model: HUB_LLM_MODEL }), signal: AbortSignal.timeout(5000) });
      const file = (await r.json()).modelfile?.match(/^FROM (.+)$/m)?.[1]?.trim();
      if (!file || !existsSync(file)) throw new Error(`no model file for ${HUB_LLM_MODEL}`);
      // --swa-full keeps the prompt start for a model with sliding window attention (Gemma).
      // --jinja: the model's own chat template.
      await endReadersOnPort(srv.port);
      const draft = kind === 'voice' ? hubDraftModel() : null;
      spawn(modelServerExe(), ['--model', file, '--port', String(srv.port), '--host', '127.0.0.1', ...srv.args, '-ngl', '0',
        ...(draft ? draftArgs(draft) : ['--swa-full']), '-cms', '8', '--cache-ram', '256', '--jinja', '--no-webui', '-lv', '2', ...(srv.restore ? ['--slot-save-path', slotDir()] : [])], {
        detached: true,
        stdio: ['ignore', log, log],
        windowsHide: true,
      }).unref();
      console.log(`[Steward] Launched the ${srv.label} (${HUB_LLM_MODEL}) with ${modelServerExe()}${draft ? `, drafter ${draft}` : ''}`);
      if (srv.restore) restoreWhenUp(srv.port, 'hub');
    } catch (err) {
      console.error(`[Steward] Failed to launch the ${srv.label}:`, err.message);
    }
  };
  readerHealth(srv.port).then((body) => {
    try {
      if (JSON.parse(body || '{}').status === 'ok') {
        console.log(`[Steward] The ${srv.label} is already serving on :${srv.port} — reusing`);
        return;
      }
    } catch {}
    launch();
  }).catch(() => launch());
}
function startHubLlm() { startHubServer('voice'); }
function startHubBgLlm() { startHubServer('background'); }

// Like the voice reader: detached, reused when already running, one launch a minute.
let _photoReaderLaunchedAt = 0;
function startPhotoReader() {
  const launch = async () => {
    if (Date.now() - _photoReaderLaunchedAt < 60_000) return;
    _photoReaderLaunchedAt = Date.now();
    let log = 'ignore';
    try { log = openSync(join(PAN_LOCAL, 'logs', 'photo-reader.log'), 'a'); } catch {}
    try {
      const r = await fetch(`${getConfiguredOllamaUrl()}/api/show`, { method: 'POST', body: JSON.stringify({ model: PHOTO_READER_MODEL }), signal: AbortSignal.timeout(5000) });
      const files = modelFiles((await r.json()).modelfile);
      if (!files || !existsSync(files.file) || !existsSync(files.projector)) throw new Error(`no model and image files for ${PHOTO_READER_MODEL}`);
      await endReadersOnPort(PHOTO_READER_PORT);
      spawn(READER_EXE, photoReaderArgs({ ...files, model: PHOTO_READER_MODEL }), {
        detached: true,
        stdio: ['ignore', log, log],
        windowsHide: true,
        env: { ...process.env, GGML_BACKEND_PATH: VULKAN_BACKEND },
      }).unref();
      console.log(`[Steward] Launched the photo reader (${PHOTO_READER_MODEL})`);
    } catch (err) {
      console.error('[Steward] Failed to launch the photo reader:', err.message);
    }
  };
  readerHealth(PHOTO_READER_PORT).then((body) => {
    try {
      if (JSON.parse(body || '{}').status === 'ok') {
        console.log(`[Steward] Photo reader already serving on :${PHOTO_READER_PORT} — reusing`);
        return;
      }
    } catch {}
    launch();
  }).catch(() => launch());
}

// ==================== SERVICE STATE MACHINE ====================
// Single source of truth for every service's lifecycle state.
// All mutations go through transitionServiceState() — never set _status directly.

const ServiceState = {
  UNKNOWN:   'unknown',   // initial — health not yet checked
  STARTING:  'starting',  // startFn called, not yet confirmed running
  RUNNING:   'running',   // confirmed healthy
  DEGRADED:  'degraded',  // running but reporting errors (e.g. no models loaded)
  DOWN:      'down',      // health check failed
  GIVING_UP: 'giving_up', // exceeded max restart cycles — manual action required
  STOPPED:   'stopped',   // intentionally disabled / not configured
};

const LEGAL_SERVICE_TRANSITIONS = {
  [ServiceState.UNKNOWN]:   [ServiceState.STARTING, ServiceState.RUNNING, ServiceState.DOWN, ServiceState.STOPPED, ServiceState.DEGRADED],
  [ServiceState.STARTING]:  [ServiceState.RUNNING, ServiceState.DOWN, ServiceState.DEGRADED],
  [ServiceState.RUNNING]:   [ServiceState.DOWN, ServiceState.DEGRADED, ServiceState.STOPPED, ServiceState.STARTING],
  [ServiceState.DEGRADED]:  [ServiceState.RUNNING, ServiceState.DOWN, ServiceState.STOPPED, ServiceState.STARTING],
  [ServiceState.DOWN]:      [ServiceState.STARTING, ServiceState.RUNNING, ServiceState.GIVING_UP, ServiceState.STOPPED],
  [ServiceState.GIVING_UP]: [ServiceState.STARTING, ServiceState.RUNNING, ServiceState.STOPPED],
  [ServiceState.STOPPED]:   [ServiceState.STARTING, ServiceState.RUNNING, ServiceState.UNKNOWN],
};

function transitionServiceState(svc, newState, reason) {
  const old = svc._status;
  if (old === newState) return true; // no-op
  const allowed = LEGAL_SERVICE_TRANSITIONS[old] || Object.values(ServiceState);
  if (!allowed.includes(newState)) {
    console.error(`[Steward] ILLEGAL transition for ${svc.id}: ${old} → ${newState} (${reason})`);
    return false;
  }
  console.log(`[Steward] ${svc.id} state: ${old} → ${newState} (${reason})`);
  svc._status = newState;
  // Broadcast to all terminal sessions so the dashboard sidebar updates immediately
  try {
    broadcastNotification('service_status', {
      service_id: svc.id,
      state: newState,
      last_error: svc._lastError || null,
    });
  } catch {}
  return true;
}

// ==================== MODEL TIERS ====================
// These define what kind of AI backend a service requires.
// Atlas displays these as badges on each service node.

const MODEL_TIERS = {
  none:        { label: 'None',        color: '#6c7086', description: 'No AI model needed' },
  local:       { label: 'Local',       color: '#a6e3a1', description: 'Local Ollama (qwen3:4b / qwen3-embedding)' },
  reasoning:   { label: 'Cloud 30B+',  color: '#89b4fa', description: "The default model (ai_model), or the job's own in job_models" },
  interactive: { label: 'Claude CLI',  color: '#f9e2af', description: 'Claude via CLI subscription (terminal + automation)' },
};

// ==================== SERVICE REGISTRY ====================
// Every PAN service is defined here. This is the single source of truth
// that Atlas, health checks, and boot sequencing all read from.

const services = [
  {
    // Always-on Claude Code PTY dedicated to computer-control voice commands.
    // The dashboard terminal stack is brittle and the user has stopped using
    // it; this is a separate background service. See claude-control.js for
    // the full design — Steward owns lifecycle (start, health-check via the
    // /status endpoint, auto-restart on PID death) so the user never has
    // to spawn a fresh claude session before issuing a voice command.
    id: 'claude-control',
    profiles: ['full', 'wearable'],  // SHIP-PLAN Phase 1 — not started in the core profile
    name: 'Claude Control',
    technicalName: 'claude-control PTY',
    description: 'Always-on Claude Code PTY for computer-control voice commands',
    modelTier: 'interactive',
    modelMinSize: 'N/A',
    modelCurrent: 'Claude Code default',
    port: null,
    healthCheck: 'function',
    healthFn: async () => {
      try {
        const { getStatus, claudeMissing } = await import('./claude-control.js');
        claudeMissing();   // looks again every 10 minutes
        let s = getStatus();
        // Installed since it was found missing: start it here (a stopped service is not restarted).
        if (!s.running && !s.missing && s.was_missing) { const { startClaudeControl } = await import('./claude-control.js'); startClaudeControl(); s = getStatus(); }
        // No claude program here (board 1200): off, not down, so no alert and no restarts.
        if (!s.running && s.missing) return { up: false, off: true, lastError: 'the claude program is not on this computer' };
        return { up: !!s.running, lastError: s.running ? null : 'PTY not running' };
      } catch (e) { return { up: false, lastError: e.message }; }
    },
    bootOrder: 1,
    dependsOn: [],
    interval: null, // always-on
    startFn: async () => {
      try {
        const { startClaudeControl } = await import('./claude-control.js');
        startClaudeControl();
      } catch (e) { console.warn('[Steward] claude-control startFn failed:', e.message); }
    },
    stopFn: async () => {
      try {
        const { stopClaudeControl } = await import('./claude-control.js');
        stopClaudeControl();
      } catch {}
    },
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'ollama',
    name: 'Local Intelligence',
    technicalName: 'Ollama',
    get description() { return `Ollama model server at ${getOllamaUrl()} — embeddings + inference`; },
    modelTier: 'none',
    modelMinSize: 'N/A',
    modelCurrent: 'N/A (serves models, not a consumer)',
    port: 11434,
    healthCheck: 'url',
    healthEndpoint: '/api/tags',
    bootOrder: 1,
    dependsOn: [],
    interval: null, // always-on process
    // #470: startFn was a no-op that printed "auto-start disabled" on every restart
    // attempt and falsely transitioned the service to STARTING -> DOWN in a loop.
    // Setting startFn: null short-circuits the auto-restart loop in checkPortHealth's
    // post-check restart logic (line ~724 only triggers when startFn is defined).
    // Ollama recovery now relies on the external `ollama serve` process being up.
    startFn: null,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'embeddings',
    name: 'Resonance',
    technicalName: 'Embeddings',
    description: 'Vector text encoding for memory search (1024D)',
    modelTier: 'local',
    modelMinSize: '0.6B',
    modelCurrent: 'qwen3-embedding (Ollama)',
    port: null,
    healthCheck: 'function',
    bootOrder: 2,
    dependsOn: ['ollama'],
    interval: null, // on-demand
    startFn: null,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'whisper',
    name: 'Whisper STT',
    description: 'Voice-to-text batch transcription (faster-whisper base, GPU)',
    modelTier: 'local',
    modelMinSize: '~145MB (base)',
    modelCurrent: 'faster-whisper-base',
    port: 7782,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    // Turned off 2026-07-31 per user — desktop dictation is unused and the two
    // python workers (:7782/:7783) sat at ~4.3GB resident. "Turn off, don't
    // delete": flip feature_toggles.whisper = true to bring it back.
    toggle: 'whisper',
    defaultEnabled: false,
    startFn: () => {
      const whisperScript = join(__dirname, 'whisper-server.py');
      // Whisper is spawned detached + unref'd so it survives Craft swaps.
      // BUT the nuke-on-startFn step used to kill the healthy survivor and
      // start fresh, causing a 60-second voice outage on every swap — the
      // whole Python warmup + faster-whisper model load. (Events at
      // 2026-06-03 15:13:45 → 15:14:45 confirm.)
      //
      // New behavior: before killing anything, probe :7782 with GET /. If
      // a whisper is already serving healthy, reuse it — no kill, no
      // respawn, instant boot. The zombie-accumulation concern from the
      // original comment ("11 instances eating 21GB") is still handled
      // because:
      //   1. If port :7782 responds healthy, only that one process owns
      //      the port — others would have failed to bind.
      //   2. If port :7782 is dead, we fall through to the original
      //      kill-then-spawn path so any orphans get reaped.
      // Net: zero downtime on swap when whisper is already healthy, full
      // recovery when it isn't.
      const launchWhisper = () => {
        try {
          spawn('python', [whisperScript], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
          console.log('[Steward] Launched whisper-server.py (killed any prior instances first)');
        } catch (err) {
          console.error('[Steward] Failed to launch whisper-server.py:', err.message);
        }
      };
      let launched = false;
      const launchOnce = () => { if (!launched) { launched = true; launchWhisper(); } };
      const killThenLaunch = () => {
        try {
          const killProc = spawn('powershell', [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*whisper-server*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
          ], { stdio: 'ignore', windowsHide: true, shell: false });
          killProc.on('error', () => launchOnce());
          killProc.on('close', () => launchOnce());
          setTimeout(() => {
            try { killProc.kill('SIGKILL'); } catch {}
            launchOnce();
          }, 8000);
        } catch (err) {
          console.warn('[Steward] Whisper pre-kill spawn failed (non-fatal):', err.message);
          launchOnce();
        }
      };
      // Port-health probe FIRST. If alive, reuse and skip the whole dance.
      const probe = httpGet('http://127.0.0.1:7782/', { timeout: 2000 });
      probe.then(body => {
        try {
          const parsed = JSON.parse(body || '{}');
          if (parsed?.status === 'ok' && parsed?.engine) {
            console.log('[Steward] Whisper already healthy on :7782 — reusing (zero-downtime swap)');
            launched = true; // suppress fallback launch
            return;
          }
        } catch {}
        // Healthy-shaped response missing → treat as dead, full restart.
        killThenLaunch();
      }).catch(() => killThenLaunch());
    },
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  // AHK RETIRED — voice hotkeys now handled natively by Tauri shell.
  // The Tauri shell registers XButton1→Win+H and XButton2→dictate-vad.py directly.
  {
    id: 'voice-shell',
    profiles: ['full'],  // SHIP-PLAN Phase 1 — not started in the core profile
    name: 'Voice Shell',
    technicalName: 'Tauri Shell',
    description: 'Native Windows dashboard & voice hotkey listener',
    modelTier: 'none',
    modelMinSize: 'N/A',
    modelCurrent: 'N/A',
    port: null,
    healthCheck: 'process',
    processName: 'pan-shell.exe',
    userOnly: true,
    bootOrder: 4,
    dependsOn: ['whisper'],
    interval: null,
    startFn: null, // Launched by PAN.bat, not steward
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'classifier',
    name: 'Augur',
    technicalName: 'Classifier',
    description: 'Event processor — marks events, triggers Dream when enough accumulate',
    modelTier: 'reasoning',
    modelMinSize: '8B',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 5,
    dependsOn: [],
    interval: '5m',
    intervalMs: 5 * 60 * 1000,
    startFn: () => startClassifier(5 * 60 * 1000),
    stopFn: () => stopClassifier(),
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'intuition',
    name: 'Intuition',
    technicalName: 'Dimensional State Daemon',
    description: 'Live situational state — fuses events+wrap+sensors into what Commander is doing right now. Read by PAN voice layer, Forge/AutoDev, and Atlas.',
    modelTier: 'reasoning',
    modelMinSize: '8B',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 5,
    dependsOn: [],
    interval: '60s',
    intervalMs: 60 * 1000,
    startFn: () => startIntuition(60 * 1000, () => reportServiceRun('intuition')),
    stopFn: () => stopIntuition(),
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'stack-scanner',
    profiles: ['full'],  // SHIP-PLAN Phase 1 — not started in the core profile
    name: 'Cartographer',
    technicalName: 'Stack Scanner',
    description: 'Tech stack discovery from project files (package.json, Cargo.toml, etc.)',
    modelTier: 'none',
    modelMinSize: 'N/A',
    modelCurrent: 'code analysis only · no model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 6,
    dependsOn: [],
    interval: '6h',
    intervalMs: 6 * 60 * 60 * 1000,
    startFn: () => startStackScanner(6 * 60 * 60 * 1000),
    stopFn: () => stopStackScanner(),
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'dream',
    profiles: ['full', 'wearable'],  // core to PAN's mind — builds the living situational-state doc; Consolidation (already wearable) depends on it
    name: 'Dream Cycle',
    description: 'Consolidates events into living state document (.pan-state.md)',
    modelTier: 'reasoning',
    modelMinSize: '30B+',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 7,
    dependsOn: ['embeddings', 'classifier'],
    interval: '6h',
    intervalMs: 6 * 60 * 60 * 1000,
    startFn: () => startDream(6 * 60 * 60 * 1000),
    stopFn: () => stopDream(),
    toggle: 'dream',
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'consolidation',
    profiles: ['full', 'wearable'],  // SHIP-PLAN Phase 1 — not started in the core profile
    name: 'Archivist',
    technicalName: 'Memory Consolidation',
    description: 'Extracts episodes, facts, procedures from events into vector memory',
    modelTier: 'reasoning',
    modelMinSize: '30B+',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 8,
    dependsOn: ['embeddings', 'dream'],
    interval: '12h',
    intervalMs: 12 * 60 * 60 * 1000,
    startFn: () => {
      // Run consolidation on a 12h timer (also triggered by dream cycle). A run files at most
      // 200 events; while one comes back full, the next follows in 20 minutes until the
      // backlog is filed.
      const run = () => consolidateMemory({ useLLM: true })
        .then((r) => {
          reportServiceRun('consolidation');
          if (r?.more) services.find(s => s.id === 'consolidation')._catchup = setTimeout(run, 20 * 60 * 1000);
        })
        .catch(err => reportServiceRun('consolidation', err.message));
      setTimeout(run, 5 * 60 * 1000); // first run after 5 min
      services.find(s => s.id === 'consolidation')._timer = setInterval(run, 12 * 60 * 60 * 1000);
      // Things (memory/things.js): a new name in his words is understood within minutes, not at
      // the next 12 hour run, and its note is updated as more comes in.
      startThingsWatch();
      startProjectsWatch();   // project notes for the voice (projects.js, task 1097)
    },
    stopFn: () => {
      stopThingsWatch();
      const svc = services.find(s => s.id === 'consolidation');
      if (svc._timer) { clearInterval(svc._timer); svc._timer = null; }
      if (svc._catchup) { clearTimeout(svc._catchup); svc._catchup = null; }
    },
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    // The situational state program learns from his own turns (intuition/situation-learn.js,
    // docs/INTUITION-STATE.md section 16): retunes its settings on what he did next, writes the
    // dataset. Local arithmetic, no model. Checks hourly, runs once a day; a Craft swap restarts
    // the timer but not the day (the last run's time is in situation_learn_runs).
    id: 'situation-learner',   // no `profiles`: every profile runs it
    name: 'Situation learner',
    description: 'Retunes the situational state program from his labeled turns, writes the dataset',
    modelTier: 'none',
    modelCurrent: 'none',
    port: null,
    healthCheck: 'interval',
    bootOrder: 9,
    dependsOn: [],
    interval: '24h',
    intervalMs: 24 * 60 * 60 * 1000,
    startFn: () => {
      const svc = services.find(s => s.id === 'situation-learner');
      const tick = async () => {
        try {
          const { learnOnce } = await import('./intuition/situation-learn.js');
          const { get: dbGet } = await import('./db.js');
          let last = 0;
          try { last = dbGet('SELECT MAX(at) AS t FROM situation_learn_runs')?.t || 0; } catch {}
          if (Date.now() - last < 20 * 60 * 60 * 1000) return;
          learnOnce();
          reportServiceRun('situation-learner');
        } catch (e) { reportServiceRun('situation-learner', e.message); }
      };
      svc._first = setTimeout(tick, 10 * 60 * 1000);
      svc._timer = setInterval(tick, 60 * 60 * 1000);
    },
    stopFn: () => {
      const svc = services.find(s => s.id === 'situation-learner');
      if (svc._timer) { clearInterval(svc._timer); svc._timer = null; }
      if (svc._first) { clearTimeout(svc._first); svc._first = null; }
    },
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    // Nightly voice report (voice-report.js): yesterday's real voice turns, speed per stage and a
    // judge's score per reply, in <data>/voice-reports. Checks hourly; runs once a day between
    // 01:00 and 07:00 hub time when nobody has talked to PAN for 10 min.
    id: 'voice-report',
    name: 'Voice report',
    description: 'Scores yesterday\'s voice turns: speed per stage, reply quality, missed lines',
    modelTier: 'none',
    modelCurrent: 'gemini:gemini-3.5-flash-lite',
    port: null,
    healthCheck: 'interval',
    bootOrder: 9,
    dependsOn: [],
    interval: '24h',
    intervalMs: 24 * 60 * 60 * 1000,
    startFn: () => {
      const svc = services.find(s => s.id === 'voice-report');
      const tick = async () => {
        if (svc._running) return;
        svc._running = true;
        try {
          const { maybeRun } = await import('./voice-report.js');
          if (await maybeRun()) reportServiceRun('voice-report');
        } catch (e) { reportServiceRun('voice-report', e.message); }
        finally { svc._running = false; }
      };
      svc._first = setTimeout(tick, 12 * 60 * 1000);
      svc._timer = setInterval(tick, 60 * 60 * 1000);
    },
    stopFn: () => {
      const svc = services.find(s => s.id === 'voice-report');
      if (svc._timer) { clearInterval(svc._timer); svc._timer = null; }
      if (svc._first) { clearTimeout(svc._first); svc._first = null; }
    },
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'scout',
    profiles: ['full', 'wearable'],  // resilience: proactive provider-model refresh + tool discovery — keep the router self-healing in the lean profile
    name: 'Scout',
    description: 'Tool discovery — GitHub trending, MCP servers, AI agents, CLI tools',
    modelTier: 'reasoning',
    modelMinSize: '8B',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 9,
    dependsOn: [],
    interval: '12h',
    intervalMs: 12 * 60 * 60 * 1000,
    startFn: () => startScout(12 * 60 * 60 * 1000),
    stopFn: () => stopScout(),
    toggle: 'scout',
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'orchestrator',
    profiles: ['full', 'wearable'],  // autonomous: findings -> tasks (deps Dream+Scout, both now on in wearable)
    name: 'Orchestrator',
    description: 'Autonomous agent — processes findings, generates tasks, identifies gaps',
    modelTier: 'reasoning',
    modelMinSize: '30B+',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 10,
    dependsOn: ['dream', 'scout'],
    interval: '4h',
    intervalMs: 4 * 60 * 60 * 1000,
    startFn: () => startOrchestrator(4 * 60 * 60 * 1000),
    stopFn: () => stopOrchestrator(),
    toggle: 'orchestrator',
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'evolution',
    profiles: ['full', 'wearable'],  // self-improvement loop — kept on per user
    name: 'Evolution Engine',
    description: 'Self-improvement — observes behavior, critiques, generates config changes',
    modelTier: 'reasoning',
    modelMinSize: '70B+',
    modelCurrent: 'default model',
    port: null,
    healthCheck: 'interval',
    bootOrder: 11,
    dependsOn: ['dream', 'consolidation'],
    interval: '6h',
    intervalMs: 6 * 60 * 60 * 1000,
    startFn: () => {
      // Run evolution on a 6h timer (also triggered after dream)
      const run = () => runEvolution()
        .then(() => reportServiceRun('evolution'))
        .catch(err => reportServiceRun('evolution', err.message));
      setTimeout(run, 10 * 60 * 1000); // first run after 10 min
      services.find(s => s.id === 'evolution')._timer = setInterval(run, 6 * 60 * 60 * 1000);
    },
    stopFn: () => {
      const svc = services.find(s => s.id === 'evolution');
      if (svc._timer) { clearInterval(svc._timer); svc._timer = null; }
    },
    toggle: 'evolution',
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'autodev',
    profiles: ['full', 'wearable'],  // Forge — kept on per user (harmless when idle)
    name: 'Forge',
    technicalName: 'AutoDev',
    description: 'Automated development — spawns headless Claude sessions for tasks',
    modelTier: 'interactive',
    modelMinSize: '70B+',
    modelCurrent: 'Claude Haiku (CLI)',
    port: null,
    healthCheck: 'interval',
    bootOrder: 12,
    dependsOn: ['orchestrator'],
    interval: '1h',
    intervalMs: 60 * 60 * 1000,
    startFn: () => startAutoDev(60 * 60 * 1000),
    stopFn: () => stopAutoDev(),
    toggle: 'autodev',
    defaultEnabled: false,
    _status: 'stopped',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  {
    id: 'tailscale',
    profiles: ['full', 'wearable'],  // SHIP-PLAN Phase 1 — not started in the core profile
    name: 'Tether',
    technicalName: 'Tailscale',
    description: 'VPN mesh for remote access (phone, laptop, server)',
    modelTier: 'none',
    modelMinSize: 'N/A',
    modelCurrent: 'N/A',
    port: null,
    healthCheck: 'process',
    processName: 'tailscaled.exe',
    bootOrder: 0, // system service, boots before PAN
    dependsOn: [],
    interval: null,
    startFn: null,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
  ...(TRANSLATE_READY ? [{
    id: 'translate',
    name: 'Translator',
    technicalName: 'Translator',
    description: 'Local translation for the interpreter (CPU)',
    modelTier: 'local',
    modelMinSize: 'N/A',
    modelCurrent: TRANSLATE_MODEL ? TRANSLATE_MODEL.split(/[\\/]/).pop() : 'none',
    port: TRANSLATE_PORT,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    startFn: startTranslator,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  }] : []),
  ...(READER_READY ? [{
    id: 'voice-reader',
    name: 'Voice reader',
    technicalName: 'Voice Reader',
    description: 'The voice model on this CPU, reading the conversation before his words arrive',
    modelTier: 'local',
    modelMinSize: 'N/A',
    modelCurrent: READER_MODEL,
    port: READER_PORT,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    startFn: startVoiceReader,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  }] : []),
  ...(HUB_LLM_READY ? [{
    id: 'hub-model-server',
    name: 'Hub model server',
    technicalName: 'Hub Model Server',
    description: 'The bigger hub model for voice turns, keeping the prompt start between turns',
    modelTier: 'local',
    modelMinSize: 'N/A',
    modelCurrent: HUB_LLM_MODEL,
    port: HUB_LLM_PORT,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    startFn: startHubLlm,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  }, {
    id: 'hub-model-bg-server',
    name: 'Hub background model server',
    technicalName: 'Hub Background Model Server',
    description: 'The same hub model for background jobs, on its own server so his voice turns read at full speed',
    modelTier: 'local',
    modelMinSize: 'N/A',
    modelCurrent: HUB_LLM_MODEL,
    port: HUB_BG_PORT,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    startFn: startHubBgLlm,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  }] : []),
  ...(PHOTO_READER_READY ? [{
    id: 'photo-reader',
    name: 'Photo reader',
    technicalName: 'Photo Reader',
    description: 'The camera\'s describing model on this machine\'s graphics chip',
    modelTier: 'local',
    modelMinSize: 'N/A',
    modelCurrent: PHOTO_READER_MODEL,
    port: PHOTO_READER_PORT,
    healthCheck: 'port',
    bootOrder: 3,
    dependsOn: [],
    interval: null, // always-on
    startFn: startPhotoReader,
    stopFn: null,
    _status: 'unknown',
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  }] : []),
  {
    id: 'pan-server',
    name: 'Core',
    technicalName: 'PAN Server',
    description: 'Core server — API, dashboard, hooks, terminal, database',
    modelTier: 'none',
    modelMinSize: 'N/A',
    modelCurrent: 'N/A',
    port: 7777,
    healthCheck: 'self', // we ARE this process
    bootOrder: 0,
    dependsOn: [],
    interval: null,
    startFn: null,
    stopFn: null,
    _status: 'running', // always running if steward is running
    _lastCheck: null,
    _lastError: null,
    _lastRun: null,
  },
];

// Index by ID for fast lookup
const serviceMap = new Map(services.map(s => [s.id, s]));

// ==================== HEALTH CHECKS ====================

async function checkPortHealth(port, path = '/') {
  return new Promise((resolve) => {
    const req = http.get({ hostname: '127.0.0.1', port, path, timeout: 3000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ up: res.statusCode < 500, data }));
    });
    req.on('error', () => resolve({ up: false }));
    req.on('timeout', () => { req.destroy(); resolve({ up: false }); });
  });
}

// Cache process-existence checks across heartbeats. tasklist + PowerShell
// both spawn conhost.exe on Windows; running them every 60s per service
// contributed to the orphan conhost pile (413 observed in the field).
// 30s cache means the heartbeat reuses a result that's at most one cycle
// stale, which is harmless: a process going up/down is detected on the next
// real check, not just within the heartbeat tick.
const _processCheckCache = new Map(); // key -> { result, ts }
const PROCESS_CHECK_TTL_MS = 30_000;

async function checkProcessRunning(processName, cmdLineMatch) {
  const cacheKey = `${processName}::${cmdLineMatch || ''}`;
  const cached = _processCheckCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < PROCESS_CHECK_TTL_MS) {
    return cached.result;
  }
  try {
    return await new Promise((resolve) => {
      let done = false;
      let proc;
      const finish = (result) => {
        if (done) return; done = true;
        try { proc?.kill('SIGKILL'); } catch {}
        _processCheckCache.set(cacheKey, { result, ts: Date.now() });
        resolve(result);
      };
      try {
        if (cmdLineMatch) {
          // PowerShell-Get-CimInstance: verify the process is running THE EXPECTED
          // script — not just any instance of the binary. Stops Steward from being
          // fooled by stale AHK processes running an old/manually-launched script.
          const escaped = cmdLineMatch.replace(/'/g, "''");
          const ps = `Get-CimInstance Win32_Process -Filter "Name = '${processName}'" | Where-Object { $_.CommandLine -like '*${escaped}*' } | Select-Object -First 1 -ExpandProperty ProcessId`;
          proc = spawn('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, shell: false });
        } else {
          // tasklist is faster and works for any-instance checks (tailscaled.exe etc.).
          proc = spawn('tasklist', ['/FI', `IMAGENAME eq ${processName}`, '/NH'], { windowsHide: true, shell: false });
        }
        const chunks = [];
        proc.stdout?.on('data', (c) => chunks.push(c));
        proc.on('error', () => finish(false));
        proc.on('close', () => {
          const out = Buffer.concat(chunks).toString('utf-8');
          finish(cmdLineMatch ? /\d+/.test(out.trim()) : out.includes(processName));
        });
        // Hard kill — PowerShell COM init can ignore SIGTERM (the documented
        // Windows pathology that left tailscale.exe / wmic / netsh hanging
        // and leaking conhost.exe parents).
        setTimeout(() => finish(false), 5000);
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  }
}

async function checkServiceHealth(svc) {
  const now = Date.now();
  try {
    switch (svc.healthCheck) {
      case 'port': {
        const result = await checkPortHealth(svc.port, svc.healthEndpoint || '/');
        transitionServiceState(svc, result.up ? ServiceState.RUNNING : ServiceState.DOWN, 'port health check');
        break;
      }
      case 'url': {
        // Health check against a full URL — single source of truth for Ollama.
        // #464: intermittent failures cause flapping (streak resets on success).
        // Changed to time-window failure counting: if ≥3 failures in 5min window,
        // transition to DOWN. Recovery requires 2 consecutive successes + 30s grace.
        const WINDOW_MS = 5 * 60 * 1000; // 5-minute rolling window
        const FAIL_THRESHOLD = 3;
        const RECOVERY_SUCCESSES = 2;
        const RECOVERY_GRACE_MS = 30 * 1000; // 30s after last failure

        // Initialize tracking on first check
        if (!svc._urlFailureHistory) svc._urlFailureHistory = [];
        if (typeof svc._urlSuccessStreak === 'undefined') svc._urlSuccessStreak = 0;

        // Clean out old failures outside the window
        const now = Date.now();
        svc._urlFailureHistory = svc._urlFailureHistory.filter(t => now - t < WINDOW_MS);

        try {
          const url = getOllamaUrl() + (svc.healthEndpoint || '/');
          const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            const models = data.models || [];
            svc._modelCount = models.length;
            svc._models = models.map(m => m.name);
            svc._urlSuccessStreak = (svc._urlSuccessStreak || 0) + 1;

            // Warn loudly if Ollama is up but has no models (e.g. upgrade wiped them)
            if (models.length === 0 && svc._lastModelCount > 0) {
              console.warn('[Steward] ⚠️ Ollama models WIPED — was ' + svc._lastModelCount + ', now 0. Client watchdog should pull minicpm-v.');
            }
            svc._lastModelCount = models.length;

            // Recovery: need consecutive successes + time since last failure
            const timeSinceLastFail = svc._urlFailureHistory.length > 0
              ? now - Math.max(...svc._urlFailureHistory)
              : Infinity;
            const shouldRecover = svc._urlSuccessStreak >= RECOVERY_SUCCESSES && timeSinceLastFail >= RECOVERY_GRACE_MS;
            const isDown = svc._status === ServiceState.DOWN;

            // Always transition from non-DOWN states, or from DOWN only if recovery conditions met
            if (!isDown || shouldRecover) {
              transitionServiceState(svc, models.length === 0 ? ServiceState.DEGRADED : ServiceState.RUNNING, 'url health check ok');
            }
          } else {
            // Capture the real error so the status_change event has a reason,
            // not error:null. Before this, Ollama could be down for 4+ days
            // with every event saying error:null — the user had no visible
            // signal about what was wrong (port unreachable / timeout / etc).
            const reason = `HTTP ${res.status}`;
            svc._lastError = `url health check ${reason}`;
            svc._urlFailureHistory.push(now);
            svc._urlSuccessStreak = 0;
            const failCount = svc._urlFailureHistory.length;
            if (failCount >= FAIL_THRESHOLD) {
              transitionServiceState(svc, ServiceState.DOWN, `url health check ${reason} (${failCount}/${FAIL_THRESHOLD} in 5min window)`);
            } else {
              console.warn(`[Steward] ${svc.id} ${reason} (${failCount}/${FAIL_THRESHOLD} in 5min) — debouncing`);
            }
          }
        } catch (urlErr) {
          // Same root cause as above — without saving _lastError here, every
          // single Ollama-down event read error:null while console had the
          // useful 'fetch failed' / 'ECONNREFUSED' / 'timeout' detail.
          svc._lastError = `url health check failed: ${urlErr.message}`;
          svc._urlFailureHistory.push(now);
          svc._urlSuccessStreak = 0;
          const failCount = svc._urlFailureHistory.length;
          if (failCount >= FAIL_THRESHOLD) {
            transitionServiceState(svc, ServiceState.DOWN, `url health check failed (${failCount}/${FAIL_THRESHOLD} in 5min): ${urlErr.message}`);
          } else {
            console.warn(`[Steward] ${svc.id} health check failed (${failCount}/${FAIL_THRESHOLD} in 5min): ${urlErr.message} — debouncing`);
          }
        }
        break;
      }
      case 'process': {
        const running = await checkProcessRunning(svc.processName, svc.processCmdLineMatch);
        transitionServiceState(svc, running ? ServiceState.RUNNING : ServiceState.DOWN, 'process health check');
        break;
      }
      case 'interval': {
        if (svc._status === ServiceState.STOPPED || svc._status === ServiceState.UNKNOWN) {
          // Never started or explicitly stopped — leave as-is
          break;
        }
        // Service was started — verify it's still alive by checking _lastRun
        if (svc._lastRun && svc.intervalMs) {
          const elapsed = now - svc._lastRun;
          // If 3x the interval has passed without a reportServiceRun call, it's dead
          const overdueThreshold = svc.intervalMs * 3;
          if (elapsed > overdueThreshold) {
            svc._lastError = `Overdue: last run ${Math.round(elapsed / 60000)}m ago (expected every ${Math.round(svc.intervalMs / 60000)}m)`;
            transitionServiceState(svc, ServiceState.DOWN, svc._lastError);
          }
        }
        break;
      }
      case 'self': {
        transitionServiceState(svc, ServiceState.RUNNING, 'self check');
        break;
      }
      case 'function': {
        // Two paths under the function-health bucket:
        //   1. If the service defines svc.healthFn, call it. The function
        //      returns { up: bool, lastError: string|null }. This is the
        //      generic path — used by claude-control and any future service
        //      that needs custom liveness logic.
        //   2. Otherwise (legacy embeddings behavior), defer to ollama's
        //      state since embeddings rides on it.
        if (typeof svc.healthFn === 'function') {
          try {
            const r = await svc.healthFn();
            if (r?.up) {
              svc._lastError = null;
              transitionServiceState(svc, ServiceState.RUNNING, 'function health check ok');
            } else if (r?.off) {
              // Not on this computer (a missing program): stopped, the way a switched off service is.
              svc._lastError = r.lastError || null;
              transitionServiceState(svc, ServiceState.STOPPED, `not here: ${svc._lastError}`);
            } else {
              svc._lastError = r?.lastError || 'health function reported down';
              transitionServiceState(svc, ServiceState.DOWN, `function health check: ${svc._lastError}`);
            }
          } catch (err) {
            svc._lastError = err.message;
            transitionServiceState(svc, ServiceState.DOWN, `function health check threw: ${err.message}`);
          }
        } else {
          const ollamaSvc = serviceMap.get('ollama');
          transitionServiceState(svc, ollamaSvc?._status === ServiceState.RUNNING ? ServiceState.RUNNING : ServiceState.DEGRADED, 'function health check');
        }
        break;
      }
      default:
        transitionServiceState(svc, ServiceState.UNKNOWN, 'unknown health check type');
    }
  } catch (err) {
    svc._lastError = err.message;
    transitionServiceState(svc, ServiceState.DOWN, `health check threw: ${err.message}`);
  }
  svc._lastCheck = now;
}

// ==================== BOOT SEQUENCE ====================

let _healthInterval = null;
let _toggles = {};

function loadToggles() {
  try {
    const row = get("SELECT value FROM settings WHERE key = 'feature_toggles'");
    if (row) _toggles = JSON.parse(row.value);
  } catch {}
  return _toggles;
}

// SHIP-PLAN Phase 1 — services tagged profiles:['full'] don't exist in the
// core profile: not booted, not health-checked, not listed in status/Atlas.
// Absence of the field = runs in every profile.
function inProfile(svc) {
  return !svc.profiles || svc.profiles.includes(PROFILE);
}

function isServiceEnabled(svc) {
  // Profile gate first — a service outside the active profile is never
  // eligible regardless of toggles.
  if (!inProfile(svc)) return false;
  // Skip user-session-only services when running in service/Session 0 mode.
  // These need a desktop, console, or input simulation to function.
  if (svc.userOnly && IS_SERVICE_MODE) return false;
  if (!svc.toggle) return true; // no toggle = always enabled
  if (svc.defaultEnabled === false) return _toggles[svc.toggle] === true;
  return _toggles[svc.toggle] !== false;
}

async function bootAll() {
  console.log('[Steward] Starting boot sequence...');
  loadToggles();

  // Sort by boot order
  const bootable = services
    .filter(s => s.startFn && isServiceEnabled(s))
    .sort((a, b) => a.bootOrder - b.bootOrder);

  // Check external services first (ollama, whisper, ahk, tailscale).
  // userOnly services are skipped in service mode (no desktop to talk to).
  const externals = services.filter(s => inProfile(s) && !s.startFn && s.healthCheck !== 'self' && !(s.userOnly && IS_SERVICE_MODE));
  for (const svc of externals) {
    await checkServiceHealth(svc);
    const icon = svc._status === 'running' ? '✓' : svc._status === 'down' ? '✗' : '?';
    console.log(`[Steward] ${icon} ${svc.name}: ${svc._status}`);
  }
  if (IS_SERVICE_MODE) {
    console.log('[Steward] Service mode — userOnly services skipped (AHK, etc.)');
  }

  // Boot internal services in order
  for (const svc of bootable) {
    try {
      console.log(`[Steward] Starting ${svc.name} (${svc.interval}, model: ${svc.modelTier === 'none' ? 'none' : svc.modelCurrent})...`);
      transitionServiceState(svc, ServiceState.STARTING, 'bootAll');
      svc.startFn();
      transitionServiceState(svc, ServiceState.RUNNING, 'startFn returned');
      svc._lastRun = Date.now();
    } catch (err) {
      svc._lastError = err.message;
      transitionServiceState(svc, ServiceState.DOWN, `startFn threw: ${err.message}`);
      console.error(`[Steward] ✗ ${svc.name} failed to start: ${err.message}`);
    }
  }

  // Start health monitoring (every 60 seconds)
  _healthInterval = setInterval(healthCheck, 60 * 1000);

  // Sleep/wake recovery — must start after boot so first gap doesn't false-trigger
  startSleepWakeDetector();

  // Run initial health check
  await healthCheck();

  const active = services.filter(inProfile);
  const running = active.filter(s => s._status === 'running').length;
  console.log(`[Steward] Boot complete: ${running}/${active.length} services up (profile: ${PROFILE})`);
}

async function shutdownAll() {
  console.log('[Steward] Shutting down all services...');
  if (_healthInterval) {
    clearInterval(_healthInterval);
    _healthInterval = null;
  }

  // Shutdown in reverse boot order
  const stoppable = services
    .filter(s => s.stopFn && (s._status === ServiceState.RUNNING || s._status === ServiceState.DEGRADED || s._status === ServiceState.STARTING))
    .sort((a, b) => b.bootOrder - a.bootOrder);

  for (const svc of stoppable) {
    try {
      console.log(`[Steward] Stopping ${svc.name}...`);
      svc.stopFn();
      transitionServiceState(svc, ServiceState.STOPPED, 'shutdownAll');
    } catch (err) {
      console.error(`[Steward] Error stopping ${svc.name}: ${err.message}`);
    }
  }
  console.log('[Steward] All services stopped.');
}

// ==================== HEALTH MONITORING ====================

function logServiceEvent(serviceId, action, details = {}) {
  try {
    insert(`INSERT INTO events (session_id, event_type, data) VALUES (:sid, :type, :data)`, {
      ':sid': 'steward',
      ':type': 'StewardAction',
      ':data': JSON.stringify({
        service: serviceId,
        action,
        ...details,
        timestamp: Date.now(),
      })
    });
  } catch {}
}

async function healthCheck() {
  for (const svc of services) {
    // Services outside the active profile don't exist — no checks, no alerts.
    if (!inProfile(svc)) continue;
    // Skip userOnly services entirely in service/Session 0 mode — checking
    // them just produces "down" + auto-restart loops that can never succeed.
    if (svc.userOnly && IS_SERVICE_MODE) continue;
    const prevStatus = svc._status;
    await checkServiceHealth(svc);

    // Detect status transitions and log them
    // (transitionServiceState also broadcasts service_status; this logs to DB and widget update)
    if (prevStatus !== svc._status && prevStatus !== ServiceState.UNKNOWN) {
      logServiceEvent(svc.id, 'status_change', {
        from: prevStatus,
        to: svc._status,
        error: svc._lastError,
      });
      try { broadcastNotification('widget_update', { widget: 'services' }); } catch {}

      // Alert on transition to DOWN. Previously only the giving-up branch
      // (after 5 failed restart attempts) ever created an alert — services
      // without a startFn (i.e. remote services like Ollama on minipc)
      // would NEVER alert because they couldn't be auto-restarted. Ollama
      // went down 2026-06-01 at 10:59 and stayed silent for 4+ days. Now:
      // every DOWN transition creates a single alert immediately, with the
      // captured _lastError so the user can see what actually broke.
      // Duplicate alerts for the same service in a short window are guarded
      // by the alerts table's natural deduplication via status='open' rows.
      if (svc._status === ServiceState.DOWN) {
        svc._downSince = Date.now();
        try {
          createAlert({
            alert_type: 'service_down',
            severity: svc.startFn ? 'warning' : 'critical', // remote services can't self-heal → critical
            title: `${svc.name} is DOWN`,
            detail: JSON.stringify({
              service: svc.id,
              name: svc.name,
              was: prevStatus,
              error: svc._lastError || '(no error captured)',
              port: svc.port || null,
              healthCheck: svc.healthCheck || null,
              startFn_available: !!svc.startFn,
              hint: svc.startFn
                ? 'Steward will attempt auto-restart with exponential backoff.'
                : 'Remote service — Steward cannot restart this. Manual intervention required on the hosting machine.',
            }),
          });
        } catch (e) {
          console.warn(`[Steward] createAlert failed for ${svc.id} DOWN:`, e.message);
        }
      } else if (svc._status === ServiceState.RUNNING && svc._downSince) {
        // Recovery — log how long we were down so the timeline panel shows it.
        const downMs = Date.now() - svc._downSince;
        svc._downSince = null;
        logServiceEvent(svc.id, 'recovered', { down_for_ms: downMs, down_for_min: Math.round(downMs / 60000) });
      }
    }

    // Auto-restart services that have a startFn and are down — with backoff.
    // If a service keeps flapping (down → restart → down) we exponentially
    // delay further restarts so we don't burn CPU + spawn processes once a
    // minute forever (the AHK / Voice.ahk loop that crashed PAN on 2026-04-08).
    // #438: if a restart was just attempted, give it one health check cycle grace period
    // before treating it as 'down' again — prevents false failure increments.
    if (svc._restartPending) {
      svc._restartPending = false; // consumed — next cycle will evaluate normally
      continue;
    }
    if (svc._status === ServiceState.DOWN && svc.startFn && isServiceEnabled(svc)) {
      const now = Date.now();
      svc._restartFailures = svc._restartFailures || 0;
      svc._restartCooldownUntil = svc._restartCooldownUntil || 0;
      if (now < svc._restartCooldownUntil) {
        // still cooling down — skip silently
      } else if (svc._restartFailures >= 5) {
        // Give up after 5 failed restart cycles — transition to GIVING_UP state once.
        if (svc._status !== ServiceState.GIVING_UP) {
          console.error(`[Steward] ${svc.name} failed ${svc._restartFailures} restart cycles — giving up. Manual restart required.`);
          logServiceEvent(svc.id, 'restart_giveup', { failures: svc._restartFailures });
          createAlert({
            alert_type: 'service_crash',
            severity: 'critical',
            title: `${svc.name} failed ${svc._restartFailures} restart cycles — gave up`,
            detail: JSON.stringify({
              service: svc.id,
              name: svc.name,
              failures: svc._restartFailures,
              lastError: svc._lastError,
              hint: 'Manual restart required. Check logs for root cause.'
            })
          });
          transitionServiceState(svc, ServiceState.GIVING_UP, `${svc._restartFailures} failed restarts`);
        }
      } else {
        try {
          console.log(`[Steward] Auto-restarting ${svc.name}... (attempt ${svc._restartFailures + 1})`);
          transitionServiceState(svc, ServiceState.STARTING, `auto-restart attempt ${svc._restartFailures + 1}`);
          svc.startFn();
          // #438: do NOT transition to RUNNING here — let the next health check confirm it.
          // Setting it immediately caused the health check to find it "still starting",
          // flip it back to 'down', and increment _restartFailures even on a good restart.
          svc._restartPending = true; // #438: grace flag — skip one 'down' detection cycle
          svc._lastRun = Date.now();
          logServiceEvent(svc.id, 'restart', { success: true });
          // Exponential backoff: 1m, 2m, 4m, 8m, 16m.
          // #438: only increment failure counter in the catch block (startFn threw)
          svc._restartCooldownUntil = now + Math.min(60_000 * Math.pow(2, svc._restartFailures), 16 * 60_000);
        } catch (err) {
          svc._lastError = err.message;
          console.error(`[Steward] Failed to restart ${svc.name}: ${err.message}`);
          logServiceEvent(svc.id, 'restart', { success: false, error: err.message });
          svc._restartFailures += 1; // #438: only increment when startFn() actually threw
          transitionServiceState(svc, ServiceState.DOWN, `restart failed: ${err.message}`);
          svc._restartCooldownUntil = now + Math.min(60_000 * Math.pow(2, svc._restartFailures - 1), 16 * 60_000);
        }
      }
    } else if (svc._status === ServiceState.RUNNING && svc._restartFailures) {
      // Service recovered — reset backoff counters.
      svc._restartFailures = 0;
      svc._restartCooldownUntil = 0;
    }
  }

  // Craft HTTP responsiveness check — if the proxy at 7777 doesn't respond within 5s,
  // Craft is hung (Super-Carrier is permanent and always responds, but it proxies to Craft).
  // Trigger a swap so the next page load or WS reconnect gets a healthy Craft.
  try {
    await fetch('http://127.0.0.1:7777/health', { signal: AbortSignal.timeout(5_000) });
  } catch (err) {
    console.warn(`[Steward] Craft appears unresponsive (${err.message}) — triggering swap`);
    triggerCraftSwap(`craft-http-timeout: ${err.message}`);
  }

  // Clean zombie PTY sessions (connected but no activity for 2 hours)
  await cleanZombieSessions();

  // Detect orphaned AI CLI processes (parent PTY gone, still alive).
  // ALERT ONLY — never kills. User investigates and handles manually.
  await detectOrphanAiProcesses();

  // End Ollama runners whose `ollama serve` is gone (always killed, see below).
  await reapOrphanOllamaRunners();

  // DISABLED — ensureAiInSessions() ancestor walk was broken,
  // terminal.js already auto-launches AI on new PTY sessions.
  // ensureAiInSessions();

  // ── Memory watchdog ──────────────────────────────────────────────
  // Alert when Node heap grows past threshold (likely leak).
  const MEMORY_WARN_MB = 300;
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / 1048576);
  const heapMb = Math.round(mem.heapUsed / 1048576);
  if (rssMb > MEMORY_WARN_MB) {
    const existing = get("SELECT id FROM alerts WHERE alert_type = 'memory_high' AND status IN ('open', 'acknowledged') LIMIT 1");
    if (!existing) {
      console.warn(`[Steward] ⚠ Memory high: RSS=${rssMb}MB heap=${heapMb}MB (threshold ${MEMORY_WARN_MB}MB)`);
      createAlert({
        alert_type: 'memory_high',
        severity: 'warning',
        title: `PAN memory high: ${rssMb}MB RSS`,
        detail: `RSS=${rssMb}MB, heap=${heapMb}MB, uptime=${Math.round(process.uptime())}s. Possible memory leak — consider restarting.`,
      });
    }
  }

  // Remote Ollama watchdog removed (Part 4 refactor):
  // The 'ollama' service entry uses healthCheck:'url' against getOllamaUrl().
  // This already works whether Ollama is local or on Mini PC — single source of truth.

  // Heartbeat — stored as a single upsert-able setting, NOT an events row.
  // Appending one event per 60s cycle bloated the DB by ~90k StewardHeartbeat
  // rows (pure telemetry, worthless for memory recall). Liveness readers now
  // use the 'steward_heartbeat' setting (see server.js health check).
  try {
    const summary = services.filter(inProfile).map(s => `${s.id}:${s._status}`).join(',');
    run(`INSERT INTO settings (key, value, updated_at)
         VALUES ('steward_heartbeat', :v, datetime('now','localtime'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, {
      ':v': JSON.stringify({
        timestamp: Date.now(),
        services: services.filter(inProfile).map(s => ({
          id: s.id, status: s._status, lastCheck: s._lastCheck, lastError: s._lastError,
          modelCurrent: (s.modelTier === 'reasoning' ? getConfiguredModel(s.id) : null) || s.modelCurrent,
          modelTier: s.modelTier,
        })),
        summary
      })
    });
  } catch {}
}

// ── Sleep/Wake + Craft self-healing ──────────────────────────────────────────
// Craft swap cooldown — prevents thrashing if wake fires multiple times quickly
let _craftSwapCooldownUntil = 0;

async function triggerCraftSwap(reason) {
  const now = Date.now();
  if (now < _craftSwapCooldownUntil) {
    console.log(`[Steward] Craft swap suppressed (cooldown ${Math.round((_craftSwapCooldownUntil - now) / 1000)}s): ${reason}`);
    return;
  }
  _craftSwapCooldownUntil = now + 90_000; // 90s between swaps
  console.log(`[Steward] 🔄 Triggering Craft swap: ${reason}`);
  try {
    const res = await fetch('http://127.0.0.1:7777/api/carrier/swap', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({}));
    console.log(`[Steward] Craft swap result: ok=${body.ok}`);
  } catch (err) {
    console.error(`[Steward] Craft swap failed: ${err.message}`);
  }
}

// Sleep/wake detector: setInterval fires late after system sleep.
// If two consecutive 5s heartbeats are > 30s apart, the system slept and woke.
// On wake: Craft HTTP/WS connections are dead — swap Craft to get a clean slate.
// Pipe adapters that were mid-response are also reset so sessions accept input immediately.
let _lastHeartbeatMs = 0;
function startSleepWakeDetector() {
  _lastHeartbeatMs = Date.now();
  setInterval(() => {
    const now = Date.now();
    const gap = now - _lastHeartbeatMs;
    _lastHeartbeatMs = now;
    // Threshold raised from 30s → 5min to eliminate false positives caused
    // by CPU saturation (embeddings backfill, vision callbacks, etc.).
    // The old 30s window was within range of normal event-loop blocking
    // under heavy load → Steward fired triggerCraftSwap on a perfectly
    // alive Craft, kicking off another boot, which blocked the loop, which
    // triggered ANOTHER false swap. Infinite cascade observed today.
    //
    // A REAL sleep is multiple minutes; the OS suspends timers entirely.
    // Anything under 5 minutes is overwhelmingly likely to be load-induced
    // and we should NOT thrash the Craft swap pipeline for it.
    if (gap > 5 * 60_000) {
      const gapSec = Math.round(gap / 1000);
      console.log(`[Steward] 💤 Wake from sleep detected (gap=${gapSec}s) — swapping Craft + resetting adapters`);
      triggerCraftSwap(`wake-from-sleep gap=${gapSec}s`);
      listSessions().then(sessions => {
        for (const s of sessions) {
          if (s.pipeMode && s.claudeRunning) {
            console.log(`[Steward] 🔄 Post-wake adapter reset: ${s.id}`);
            pipeResetAdapter(s.id).catch(() => {});
          }
        }
      }).catch(() => {});
    } else if (gap > 30_000) {
      // Log but don't act on suspected CPU-pressure events so we have
      // visibility into "Craft was hung but we didn't make it worse".
      console.warn(`[Steward] ⚠️  Heartbeat gap=${Math.round(gap/1000)}s — likely CPU pressure, not actual sleep (no swap triggered)`);
    }
  }, 5_000);
}

// Remote Ollama watchdog removed (Part 4 refactor).
// The ollama service entry uses healthCheck:'url' against getOllamaUrl() which
// already handles both local and remote Ollama via the configured URL.
// Two sources of truth (local health check + remote device report) caused #438.

// #807 — Frozen adapter detection: tracks messageCount per session across health cycles.
// If claudeRunning=true but messageCount hasn't moved for 5 consecutive cycles (~5min),
// the onMessage closure is likely writing to a stale session reference (after a Craft swap).
// lastOutputTs is NOT used — it updates on any PTY output and would false-positive on long tasks.
const _frozenAdapterTracker = new Map(); // sessionId → { count, cycles }

async function cleanZombieSessions() {
  try {
    const sessions = await listSessions();
    const now = Date.now();
    const seenIds = new Set();

    for (const s of sessions) {
      seenIds.add(s.id);
      const lastOut = s.lastOutputTs || 0;
      const idleMs = lastOut ? now - lastOut : 0;

      // Stuck-thinking: Claude running, no connected clients, no output for 20min → Ctrl+C
      if (s.clients === 0 && s.thinking && s.claudeRunning && idleMs > 20 * 60 * 1000) {
        console.log(`[Steward] ⚡ Stuck-thinking session ${s.id} (no clients, silent ${Math.round(idleMs / 60000)}min) — interrupting`);
        try { sendToSession(s.id, '\x03', 'steward'); } catch {}
        _frozenAdapterTracker.delete(s.id);
        continue;
      }

      // Dead zombie: no clients, no output for 2 hours → send exit
      if (s.clients === 0 && lastOut && idleMs > 2 * 60 * 60 * 1000) {
        console.log(`[Steward] 🧹 Zombie session ${s.id} (no clients, idle ${Math.round(idleMs / 60000)}min) — sending exit`);
        try { sendToSession(s.id, 'exit\r', 'steward'); } catch {}
        _frozenAdapterTracker.delete(s.id);
        continue;
      }

      // #807 — Frozen adapter detection via message count (not lastOutputTs).
      // Only check pipe sessions where Claude is running AND the user is present (clients > 0).
      // Track message count across cycles — if it doesn't grow for 5 cycles while claudeRunning,
      // the onMessage closure is stale. Reset the adapter so the next send creates a fresh one.
      if (s.pipeMode && s.claudeRunning && s.clients > 0) {
        const tracker = _frozenAdapterTracker.get(s.id);
        const count = s.messageCount ?? -1;
        if (!tracker || tracker.count !== count) {
          // Count moved (or first time seeing this session) — reset counter
          _frozenAdapterTracker.set(s.id, { count, cycles: 0 });
        } else {
          // Count frozen — increment cycle counter
          const cycles = tracker.cycles + 1;
          _frozenAdapterTracker.set(s.id, { count, cycles });
          if (cycles >= 5) {
            console.log(`[Steward] 🔄 Frozen adapter on ${s.id} (messageCount=${count} unchanged for ${cycles} cycles, claudeRunning) — auto-resetting`);
            try { await pipeResetAdapter(s.id); } catch {}
            _frozenAdapterTracker.delete(s.id);
          }
        }
      } else {
        // claudeRunning=false or no clients — clear any frozen state tracking
        _frozenAdapterTracker.delete(s.id);
      }
    }

    // Purge tracker entries for sessions that no longer exist
    for (const id of _frozenAdapterTracker.keys()) {
      if (!seenIds.has(id)) _frozenAdapterTracker.delete(id);
    }
  } catch {}
}

// Detect AI CLI (cli.js or gemini) processes whose ancestor chain does NOT include
// any of our tracked PTY pids and is older than 30 minutes.
// ALERT ONLY — never kill. User investigates orphans manually.
//
// Throttle: even though healthCheck() runs every 60s, the function still costs
// 1-3s of sync JS work (Get-CimInstance returns ~500 processes → 1-10MB of
// JSON → JSON.parse + ancestor-walk Map build all on the main thread).
// Orphan detection doesn't need real-time precision; once every 5 minutes is
// plenty. This collapses the residual periodic event-loop blocks to a
// background nuisance rather than a steady drumbeat.
const _ORPHAN_DETECT_INTERVAL_MS = 5 * 60 * 1000;
let _orphanDetectLastRun = 0;

async function detectOrphanAiProcesses() {
  if (process.platform !== 'win32') return;
  const now = Date.now();
  if (now - _orphanDetectLastRun < _ORPHAN_DETECT_INTERVAL_MS) return;
  _orphanDetectLastRun = now;
  try {
    const sessions = await listSessions();
    const ourPtyPids = new Set(sessions.map(s => s.pid).filter(Boolean));
    ourPtyPids.add(process.pid);
    if (process.ppid) ourPtyPids.add(process.ppid);

    // Search for both Claude Code and Gemini patterns.
    //
    // IMPORTANT: do NOT include CommandLine in the $all dump. The dump becomes
    // the pidmap (pid→ppid), and we only need cmd lines on the AI matches.
    // Including CommandLine for ~500 system processes was producing 5-10MB of
    // JSON every call, which JSON.parse blocked the loop on for 1-3 seconds.
    // Two passes: small full pidmap (no Cmd), separate AI-only filter (with Cmd).
    const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
$ai  = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*@anthropic-ai/claude-code/cli.js*' -or $_.CommandLine -like '*gemini*' } | Select-Object ProcessId, ParentProcessId, CreationDate, @{N='Cmd';E={ if ($_.CommandLine) { $_.CommandLine.Substring(0, [Math]::Min(200, $_.CommandLine.Length)) } else { '' } }}
$map = @{}; $all | ForEach-Object { $map[[string]$_.ProcessId] = $_.ParentProcessId }
$result = @{ ai = $ai; pidmap = $map }
$result | ConvertTo-Json -Compress -Depth 3`;
    const tmpDir = process.env.TEMP || process.env.TMP || 'C:\\Windows\\Temp';
    const psFile = join(tmpDir, 'pan-detect-orphans.ps1');
    writeFileSync(psFile, ps);
    // CRITICAL: was execSync(...) — that blocked the event loop for 180+ seconds
    // when PowerShell stalled in COM init under load, which made Carrier's perf
    // probe fail and triggered the entire Craft swap/rollback cascade.
    // runPowerShellFile is fully async with a hard kill-timer.
    const out = await runPowerShellFile(psFile, 15000);
    if (!out) return;
    let parsed;
    try { parsed = JSON.parse(out); } catch { return; }
    const aiProcs = parsed.ai ? (Array.isArray(parsed.ai) ? parsed.ai : [parsed.ai]) : [];
    if (!aiProcs.length) return;

    const pidMap = new Map();
    if (parsed.pidmap) {
      for (const [k, v] of Object.entries(parsed.pidmap)) {
        pidMap.set(parseInt(k, 10), parseInt(v, 10) || 0);
      }
    }

    // Check process registry for known PIDs
    const registryPids = new Set();
    try {
      const registry = await getProcessRegistry();
      for (const entry of registry) {
        if (entry.alive) registryPids.add(entry.pid);
      }
    } catch {}

    // Walk UP from pid through living ancestors
    function hasTrackedAncestor(pid) {
      let current = pid;
      for (let i = 0; i < 12; i++) {
        const parent = pidMap.get(current);
        if (!parent || parent === current) break;
        if (ourPtyPids.has(parent)) return true;
        current = parent;
      }
      return false;
    }

    const now = Date.now();
    const MIN_AGE_MS = 30 * 60 * 1000;
    const orphans = [];

    for (const p of aiProcs) {
      const pid = p.ProcessId;
      const ppid = p.ParentProcessId;
      const m = /\((\d+)\)/.exec(p.CreationDate || '');
      const startedAt = m ? parseInt(m[1], 10) : 0;
      const ageMs = startedAt ? (now - startedAt) : 0;

      if (registryPids.has(pid)) continue;
      if (ourPtyPids.has(ppid)) continue;
      if (hasTrackedAncestor(pid)) continue;
      if (ageMs < MIN_AGE_MS) continue;

      orphans.push({ pid, ppid, ageMin: Math.round(ageMs / 60000), cmd: (p.Cmd || '').slice(0, 100) });
    }

    if (orphans.length > 0) {
      const KILL_AGE_MIN = 60; // Auto-kill orphans older than 60 minutes
      const toKill = orphans.filter(o => o.ageMin >= KILL_AGE_MIN);
      const toWarn = orphans.filter(o => o.ageMin < KILL_AGE_MIN);

      // Auto-kill old orphans — these are confirmed leaks.
      // Was execSync — taskkill is normally fast, but keeping it sync inside
      // this every-5s heartbeat is needless event-loop risk. Use execFileAsync.
      for (const o of toKill) {
        try {
          await execFileAsync('taskkill', ['/F', '/PID', String(o.pid)], { windowsHide: true, timeout: 5000, killSignal: 'SIGKILL' });
          console.log(`[Steward] ☠ Killed orphan pid=${o.pid} (${o.ageMin}min old): ${o.cmd}`);
        } catch (killErr) {
          console.warn(`[Steward] Failed to kill orphan pid=${o.pid}: ${killErr.message}`);
        }
      }

      const summary = orphans.map(o => `pid=${o.pid} (${o.ageMin}min)`).join(', ');
      console.log(`[Steward] Detected ${orphans.length} orphan(s): ${summary} — killed ${toKill.length}, warned ${toWarn.length}`);
      logServiceEvent('orphan-detection', 'orphans_reaped', { count: orphans.length, killed: toKill.length, warned: toWarn.length, orphans });

      const existingOpen = get("SELECT id FROM alerts WHERE alert_type = 'orphan_processes' AND status IN ('open', 'acknowledged') LIMIT 1");
      if (!existingOpen) {
        createAlert({
          alert_type: 'orphan_processes',
          severity: toKill.length > 0 ? 'critical' : 'warning',
          title: `${orphans.length} orphan AI process(es) — ${toKill.length} killed, ${toWarn.length} warned`,
          detail: JSON.stringify({
            orphans,
            killed: toKill.map(o => o.pid),
            tracked_pty_pids: [...ourPtyPids],
            detected_at: new Date().toISOString(),
          })
        });
      }

      for (const s of sessions) {
        broadcastToSession(s.id, 'system_message', {
          text: `☠ ${orphans.length} orphan AI process(es): ${summary}. Killed ${toKill.length}.`,
          level: toKill.length > 0 ? 'error' : 'warning'
        });
      }
    }
  } catch (err) {
    console.error(`[Steward] detectOrphanAiProcesses error: ${err.message}`);
  }
}

// Ollama runs one llama-server.exe per loaded model and does not take them down when
// `ollama serve` itself dies or is restarted. On the hub three runners from a server
// that was gone since 10-31 (started 09-22, 10-22, 10-31) still held 22.6 GB of commit
// on 2026-11-03. Nothing can ever use a runner whose server is gone, so it is always
// ended, no age threshold and no prompt (the owner asked for exactly that). A pid can be
// reused, so the parent must also be ollama.exe and older than the runner. The voice and photo
// readers and the hub model server are PAN's own and have no Ollama parent: this ended two test
// copies on 2026-11-05, and the hub model server twice on 2026-11-28 until its port was added.
const _OLLAMA_REAP_INTERVAL_MS = 5 * 60 * 1000;
let _ollamaReapLastRun = 0;

async function reapOrphanOllamaRunners() {
  if (process.platform !== 'win32') return;
  const now = Date.now();
  if (now - _ollamaReapLastRun < _OLLAMA_REAP_INTERVAL_MS) return;
  _ollamaReapLastRun = now;
  try {
    const ps = `$out = @()
$listen = @(Get-NetTCPConnection -State Listen -LocalPort ${READER_PORT},${PHOTO_READER_PORT},${HUB_LLM_PORT},${HUB_BG_PORT},${wantPort()} -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess })
Get-CimInstance Win32_Process -Filter "Name='llama-server.exe' OR Name='ollama_llama_server.exe' OR (Name='ollama.exe' AND CommandLine LIKE '%runner%')" | ForEach-Object {
  $r = $_
  if ($r.CommandLine -like '*--port ${READER_PORT} *' -or $r.CommandLine -like '*--port ${PHOTO_READER_PORT} *' -or $r.CommandLine -like '*--port ${HUB_LLM_PORT} *' -or $r.CommandLine -like '*--port ${HUB_BG_PORT} *' -or $r.CommandLine -like '*--port ${wantPort()} *') {
    # ΠAN's own server: kept while it holds its port; a copy that lost the port to a newer one is dead weight.
    if ($listen -contains $r.ProcessId -or $r.CreationDate -gt (Get-Date).AddMinutes(-10)) { return }
    $out += [pscustomobject]@{ pid = $r.ProcessId; ppid = $r.ParentProcessId; parent = 'PAN (lost its port)'; started = $r.CreationDate.ToString('yyyy-MM-dd HH:mm'); mb = [math]::Round($r.PageFileUsage / 1KB) }
    return
  }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($r.ParentProcessId)"
  if (-not $p -or $p.Name -ne 'ollama.exe' -or $p.CreationDate -gt $r.CreationDate) {
    $out += [pscustomobject]@{ pid = $r.ProcessId; ppid = $r.ParentProcessId; parent = $(if ($p) { $p.Name } else { '' }); started = $r.CreationDate.ToString('yyyy-MM-dd HH:mm'); mb = [math]::Round($r.PageFileUsage / 1KB) }
  }
}
ConvertTo-Json -Compress -InputObject @($out)`;
    const psFile = join(process.env.TEMP || process.env.TMP || 'C:\\Windows\\Temp', 'pan-reap-ollama.ps1');
    writeFileSync(psFile, ps);
    const out = await runPowerShellFile(psFile, 15000);
    if (!out) return;
    let orphans;
    try { orphans = JSON.parse(out); } catch { return; }
    if (!Array.isArray(orphans) || !orphans.length) return;
    for (const o of orphans) {
      try {
        await execFileAsync('taskkill', ['/F', '/PID', String(o.pid)], { windowsHide: true, timeout: 5000, killSignal: 'SIGKILL' });
        console.log(`[Steward] ☠ Ended orphaned Ollama runner pid=${o.pid} (started ${o.started}, ${o.mb} MB, parent ${o.ppid} ${o.parent || 'gone'})`);
      } catch (killErr) {
        console.warn(`[Steward] Could not end Ollama runner pid=${o.pid}: ${killErr.message}`);
      }
    }
    logServiceEvent('ollama-runner-reaper', 'runners_reaped', { count: orphans.length, runners: orphans });
  } catch (err) {
    console.error(`[Steward] reapOrphanOllamaRunners error: ${err.message}`);
  }
}

// Check if active terminal sessions have a live Claude process. If not,
// relaunch claude in the PTY. This catches cases where Claude exits
// (crash, user Ctrl+C, orphan cleanup kill) but the bash session stays alive.
async function ensureClaudeInSessions() {
  if (process.platform !== 'win32') return;
  try {
    // Get all Claude CLI pids AND full process tree for ancestor walking
    const ps = `$claude = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -like '*@anthropic-ai/claude-code/cli.js*' } | Select-Object ProcessId, ParentProcessId
$all = Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ParentProcessId
$map = @{}; $all | ForEach-Object { $map[[string]$_.ProcessId] = $_.ParentProcessId }
@{ claude = $claude; pidmap = $map } | ConvertTo-Json -Compress -Depth 3`;
    const tmpDir = process.env.TEMP || process.env.TMP || 'C:\\Windows\\Temp';
    const psFile = join(tmpDir, 'pan-check-claude.ps1');
    writeFileSync(psFile, ps);
    // Was execSync — same PowerShell-COM-init hang trap as detectOrphanAiProcesses.
    // Currently this function isn't called (line ~845 is commented out), but if it
    // gets re-enabled the sync version would block the loop. Pre-emptively async.
    const out = await runPowerShellFile(psFile, 10000);

    if (!out) return; // Can't enumerate — don't blindly relaunch

    let parsed;
    try { parsed = JSON.parse(out); } catch { return; }
    const claudeProcs = parsed.claude ? (Array.isArray(parsed.claude) ? parsed.claude : [parsed.claude]) : [];

    // Build pid→ppid map for ancestor walking
    const pidMap = new Map();
    if (parsed.pidmap) {
      for (const [k, v] of Object.entries(parsed.pidmap)) {
        pidMap.set(parseInt(k, 10), parseInt(v, 10) || 0);
      }
    }

    // Walk up to 12 ancestors from a Claude process to see if ptyPid is in its chain
    function hasAncestor(pid, target) {
      let cur = pid;
      for (let i = 0; i < 12; i++) {
        const parent = pidMap.get(cur);
        if (!parent || parent === cur) return false;
        if (parent === target) return true;
        cur = parent;
      }
      return false;
    }

    // For each active session, check if its PTY pid is an ancestor of any Claude process
    const activeSessions = await listSessions();
    for (const s of activeSessions) {
      if (!s.pid) continue;

      // Walk full ancestor chain — handles conpty → bash → node (claude)
      const hasClaudeDescendant = claudeProcs.some(p =>
        p.ParentProcessId === s.pid || hasAncestor(p.ProcessId, s.pid)
      );
      if (hasClaudeDescendant) continue; // Claude is running in this session

      // No Claude found — check if we recently sent a relaunch (debounce 5 min)
      const lastRelaunch = _claudeRelaunchTimes.get(s.id) || 0;
      if (Date.now() - lastRelaunch < 300_000) continue;

      console.log(`[Steward] No Claude process in session ${s.id} (pty=${s.pid}) — relaunching`);
      try {
        sendToSession(s.id, 'claude\r', 'steward');
        _claudeRelaunchTimes.set(s.id, Date.now());
        logServiceEvent('claude-relaunch', 'auto_relaunch', { session: s.id, pty_pid: s.pid });
      } catch (err) {
        console.error(`[Steward] Failed to relaunch claude in ${s.id}: ${err.message}`);
      }
    }
  } catch (err) {
    console.error(`[Steward] ensureClaudeInSessions error: ${err.message}`);
  }
}
const _claudeRelaunchTimes = new Map();

// ==================== ATLAS DATA ====================
// Returns the full service registry with live status for Atlas rendering

// Read the actual model configured for a service from DB settings
function getConfiguredModel(serviceId) {
  try {
    const row = get("SELECT value FROM settings WHERE key = 'job_models'");
    if (row) {
      const jobModels = JSON.parse(row.value);
      if (jobModels[serviceId]) return jobModels[serviceId];
    }
    // Fall back to the global default model
    const defaultRow = get("SELECT value FROM settings WHERE key = 'ai_model'");
    if (defaultRow) return defaultRow.value.replace(/^"|"$/g, '');
  } catch {}
  return null;
}

function getAtlasData() {
  return {
    modelTiers: MODEL_TIERS,
    services: services.filter(inProfile).map(svc => ({
      id: svc.id,
      name: svc.name,
      technicalName: svc.technicalName || svc.name,
      description: svc.description,
      // Model requirements — what Atlas shows as badges
      modelTier: svc.modelTier,
      modelTierLabel: MODEL_TIERS[svc.modelTier]?.label || svc.modelTier,
      modelTierColor: MODEL_TIERS[svc.modelTier]?.color || '#6c7086',
      modelMinSize: svc.modelMinSize,
      modelCurrent: (svc.modelTier === 'reasoning' ? getConfiguredModel(svc.id) : null) || svc.modelCurrent,
      // Runtime state
      status: svc._status,
      lastCheck: svc._lastCheck,
      lastError: svc._lastError,
      lastRun: svc._lastRun,
      // Configuration
      port: svc.port,
      healthCheck: svc.healthCheck,
      processName: svc.processName || null,
      processCmdLineMatch: svc.processCmdLineMatch || null,
      interval: svc.interval,
      bootOrder: svc.bootOrder,
      dependsOn: svc.dependsOn,
      enabled: isServiceEnabled(svc),
      hasToggle: !!svc.toggle,
      toggleKey: svc.toggle || null,
    })),
    // Summary stats
    summary: {
      total: services.length,
      running: services.filter(s => inProfile(s) && s._status === ServiceState.RUNNING).length,
      stopped: services.filter(s => inProfile(s) && s._status === ServiceState.STOPPED).length,
      down: services.filter(s => inProfile(s) && (s._status === ServiceState.DOWN || s._status === ServiceState.GIVING_UP)).length,
      degraded: services.filter(s => inProfile(s) && s._status === ServiceState.DEGRADED).length,
      unknown: services.filter(s => inProfile(s) && (s._status === ServiceState.UNKNOWN || s._status === ServiceState.STARTING)).length,
    },
    timestamp: Date.now(),
  };
}

// Get a single service's status
function getServiceStatus(serviceId) {
  return serviceMap.get(serviceId) || null;
}

// Update a service's last run time (called by individual services)
function reportServiceRun(serviceId, error = null) {
  const svc = serviceMap.get(serviceId);
  if (svc) {
    svc._lastRun = Date.now();
    if (error) {
      svc._lastError = error;
      transitionServiceState(svc, ServiceState.DEGRADED, `reportServiceRun error: ${error}`);
    } else {
      svc._lastError = null;
      transitionServiceState(svc, ServiceState.RUNNING, 'reportServiceRun success');
    }
  }
}

// ==================== APP CAPABILITY SCANNER ====================
// Detects which apps are installed on this PC and updates the devices table.
// Runs once at startup (after 10s) and every 24h thereafter.

const APP_CHECKS = [
  { name: 'vlc',     paths: ['C:/Program Files/VideoLAN/VLC/vlc.exe', 'C:/Program Files (x86)/VideoLAN/VLC/vlc.exe'] },
  { name: 'chrome',  paths: ['C:/Program Files/Google/Chrome/Application/chrome.exe'] },
  { name: 'firefox', paths: ['C:/Program Files/Mozilla Firefox/firefox.exe'] },
  { name: 'spotify', paths: [`${process.env.APPDATA}/Spotify/Spotify.exe`] },
  { name: 'mpv',     paths: ['C:/Program Files/mpv/mpv.exe', 'C:/tools/mpv/mpv.exe'] },
  { name: 'discord', paths: [`${process.env.LOCALAPPDATA}/Discord/Update.exe`] },
  { name: 'obs',     paths: ['C:/Program Files/obs-studio/bin/64bit/obs64.exe'] },
  { name: 'steam',   paths: ['C:/Program Files (x86)/Steam/steam.exe'] },
  { name: 'code',    paths: [`${process.env.LOCALAPPDATA}/Programs/Microsoft VS Code/Code.exe`] },
];

async function scanInstalledApps() {
  try {
    const host = hostname();
    const detectedApps = APP_CHECKS.filter(app => app.paths.some(p => existsSync(p))).map(a => a.name);

    const device = get(`SELECT capabilities FROM devices WHERE hostname = :h`, { ':h': host });
    const existing = JSON.parse(device?.capabilities || '[]');
    const apps = detectedApps.map(a => `app:${a}`);
    const merged = [...new Set([...existing, ...apps])];

    run(`UPDATE devices SET capabilities = :c WHERE hostname = :h`, {
      ':c': JSON.stringify(merged),
      ':h': host,
    });

    console.log(`[Steward] App scan complete: ${detectedApps.length} apps detected (${detectedApps.join(', ') || 'none'})`);
  } catch (err) {
    console.error(`[Steward] App scan failed: ${err.message}`);
  }
}

// Schedule: first run 10s after boot, then every 24h
setTimeout(() => {
  scanInstalledApps();
  setInterval(scanInstalledApps, 24 * 60 * 60 * 1000);
}, 10 * 1000);

// ==================== ATLAS SUMMARY ====================
// Returns a compact plain-text snapshot of the entire PAN system.
// Used by Scout to update MEMORY.md and by the /api/v1/atlas/summary endpoint.

async function getAtlasSummary() {
  const lines = [];
  const q = (fn) => { try { return fn(); } catch { return null; } };

  // Version
  let version = '?';
  try {
    const { readFileSync } = await import('fs');
    const { join: pjoin, dirname: pdirname } = await import('path');
    const { fileURLToPath: pfu } = await import('url');
    const pkgPath = pjoin(pdirname(pfu(import.meta.url)), '../../package.json');
    version = JSON.parse(readFileSync(pkgPath, 'utf8')).version || '?';
  } catch {}

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);

  // Services summary
  const running = services.filter(s => s._status === 'running').length;
  const down = services.filter(s => ['stopped', 'down', 'error'].includes(s._status));
  const downNames = down.map(s => s.id);
  const svcLine = down.length
    ? `${running} services up, ${down.length} down: ${downNames.join(',')}`
    : `${running} services up`;

  lines.push(`PAN ${version} | ${dateStr} | ${svcLine}`);

  // AI settings
  const aiModel  = q(() => get(`SELECT value FROM settings WHERE key='ai_model'`)?.value)   || '?';
  const groq     = q(() => get(`SELECT value FROM settings WHERE key='groq_api_key'`)?.value);
  const ollamaUrl = q(() => get(`SELECT value FROM settings WHERE key='ollama_url'`)?.value) || 'NONE';
  lines.push(`AI       default=${aiModel} | groq=${groq ? 'YES' : 'NO_KEY'} | ollama=${ollamaUrl}`);

  // Devices
  const devices = q(() => all(`SELECT hostname, name, device_type, online, trusted, tailscale_ip FROM devices`)) || [];
  const deviceStr = devices.length
    ? devices.map(d => `${d.name || d.hostname}=${d.online ? 'online' : 'offline'}`).join(' · ')
    : 'NONE';
  lines.push(`DEVICES  ${deviceStr}`);

  // Sensors (webcam + screen from device_sensors/sensor_definitions)
  let webcamStatus = 'off';
  let screenStatus = 'off';
  let pendantStatus = 'disconn';
  try {
    const webcamSensor = q(() => get(`
      SELECT ds.value, ds.updated_at FROM device_sensors ds
      JOIN sensor_definitions sd ON ds.sensor_id = sd.id
      WHERE sd.name LIKE '%webcam%' OR sd.name LIKE '%camera%'
      ORDER BY ds.updated_at DESC LIMIT 1`));
    if (webcamSensor?.value) webcamStatus = 'active';

    const screenSensor = q(() => get(`
      SELECT ds.value, ds.updated_at FROM device_sensors ds
      JOIN sensor_definitions sd ON ds.sensor_id = sd.id
      WHERE sd.name LIKE '%screen%' OR sd.name LIKE '%display%'
      ORDER BY ds.updated_at DESC LIMIT 1`));
    if (screenSensor?.value) screenStatus = 'active';

    const pendantDevice = q(() => get(`SELECT online FROM devices WHERE device_type='pendant' LIMIT 1`));
    if (pendantDevice?.online) pendantStatus = 'conn';
  } catch {}

  lines.push(`SENSORS  webcam=${webcamStatus} · screen=${screenStatus} · pendant=${pendantStatus}`);

  // Smart devices
  const smartDevices = q(() => all(`SELECT name, type, room, state FROM smart_devices LIMIT 20`)) || [];
  const smartStr = smartDevices.length
    ? smartDevices.map(d => `${d.name}(${d.room || '?'})=${d.state || '?'}`).join(' · ')
    : 'NONE';
  lines.push(`SMART    ${smartStr}`);

  // DB stats
  let tableCount = '?';
  let lastEventStr = '?';
  let memoryCount = '?';
  let scoutNew = '?';

  try {
    const tc = q(() => get(`SELECT COUNT(*) as c FROM sqlite_master WHERE type='table'`));
    if (tc) tableCount = tc.c;
  } catch {}

  try {
    const lastEvt = q(() => get(`SELECT created_at FROM events ORDER BY created_at DESC LIMIT 1`));
    if (lastEvt?.created_at) {
      const diffMs = Date.now() - new Date(lastEvt.created_at).getTime();
      const diffMin = Math.round(diffMs / 60000);
      lastEventStr = diffMin < 60 ? `${diffMin}m ago` : `${Math.round(diffMin / 60)}h ago`;
    }
  } catch {}

  try {
    const mc = q(() => get(`SELECT COUNT(*) as c FROM memory_items`));
    if (mc) memoryCount = mc.c;
  } catch {}

  try {
    const sc = q(() => get(`SELECT COUNT(*) as c FROM scout_findings WHERE status='new'`));
    if (sc) scoutNew = sc.c;
  } catch {}

  lines.push(`DB       ${tableCount} tables | last_event=${lastEventStr} | memory=${memoryCount} items | scout=${scoutNew} new findings`);

  // Tasks
  let p1Open = 0, p2Open = 0, inProgress = 0, inTest = 0;
  let p1Tasks = [];
  try {
    const tasks = q(() => all(`SELECT id, title, status, priority, type FROM project_tasks WHERE status IN ('todo','in_progress','in_test') AND priority <= 2`)) || [];
    p1Open     = tasks.filter(t => t.priority === 1 && t.status === 'todo').length;
    p2Open     = tasks.filter(t => t.priority === 2 && t.status === 'todo').length;
    inProgress = tasks.filter(t => t.status === 'in_progress').length;
    inTest     = tasks.filter(t => t.status === 'in_test').length;
    p1Tasks    = tasks.filter(t => t.priority === 1).slice(0, 6);
  } catch {}

  lines.push(`TASKS    ${p1Open} P1 open · ${p2Open} P2 open · ${inProgress} in_progress · ${inTest} in_test`);

  const bugsStr = p1Tasks.length
    ? p1Tasks.map(t => `#${t.id} ${t.title}`).join(' · ')
    : 'none';
  lines.push(`BUGS     ${bugsStr}`);

  // Recent commits
  let commitsStr = '?';
  try {
    const panDir = join(__dirname, '../../');
    const gitOut = execSync('git log --oneline -5', { cwd: panDir, encoding: 'utf-8', timeout: 5000, windowsHide: true });
    const commits = gitOut.trim().split('\n').slice(0, 3).map(l => l.trim());
    commitsStr = commits.join(' · ');
  } catch {}
  lines.push(`COMMITS  ${commitsStr}`);

  // Atlas apps
  let appsStr = 'NONE';
  try {
    const atlasApps = q(() => all(`SELECT id, name FROM atlas_apps ORDER BY last_seen DESC LIMIT 10`)) || [];
    if (atlasApps.length) appsStr = atlasApps.map(a => `${a.id}(${a.name})`).join(' · ');
  } catch {}
  lines.push(`APPS     ${appsStr}`);

  // Search hint
  lines.push(`SEARCH   events(event_type,data,created_at) · memory_items(item_type,content,confidence)`);
  lines.push(`         project_tasks(status,priority,title) · settings(key,value)`);
  lines.push(`         episodic_memories(summary,importance) · device_presence(device_id,activity,as_of)`);

  return lines.join('\n');
}

export {
  bootAll,
  shutdownAll,
  healthCheck,
  getAtlasData,
  getAtlasSummary,
  getServiceStatus,
  reportServiceRun,
  scanInstalledApps,
  services,
  MODEL_TIERS,
};

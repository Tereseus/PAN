#!/usr/bin/env node
// PAN Client — connects any computer to the PAN hub.
//
// Usage:
//   node pan-client.js --hub ws://100.x.x.x:7777 --token <invite-token>
//   node pan-client.js --hub ws://100.x.x.x:7777 --token <invite-token> --name bedroom-pc
//
// Persists config to pan-client-config.json after first registration.
// Reconnects automatically on disconnect (exponential backoff, max 30s).
//
// Command types handled:
//   shell_exec, notification, open_app, open_url, tts_speak, screenshot,
//   media_control, display_control, file_transfer, eval_window (stub),
//   ble_scan (stub), smart_home (stub)

import { WebSocket } from 'ws';
import { machineStatusCached } from './machine-status.js';
import { startJobRunner } from './job-runner.js';
import { healthCached } from './health.js';
import { execFile, execFileSync, exec, execSync, spawn } from 'child_process';
import { existsSync as fsExistsSync, readFileSync, writeFileSync, existsSync, mkdirSync, createWriteStream, unlinkSync, openSync, closeSync, writeSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { hostname, platform, arch, totalmem, freemem, cpus, tmpdir } from 'os';
import * as os from 'os';
import { createInterface } from 'readline';
import https from 'https';
import http from 'http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(__dirname, 'pan-client-config.json');
const VERSION = '1.0.0';
const PLATFORM = platform(); // win32 | linux | darwin
const IS_WINDOWS = PLATFORM === 'win32';

// ── Args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf('--' + name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

// ── Config ──────────────────────────────────────────────────────────────────
let config = {};
if (existsSync(CONFIG_FILE)) {
  try { config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch {}
}
function saveConfig() {
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

const HUB_WS  = arg('hub')   || config.hub_ws  || process.env.PAN_HUB_WS;
const TOKEN   = arg('token') || config.token   || process.env.PAN_TOKEN;
const NAME    = arg('name')  || config.name    || hostname();
const DEVICE_ID = config.device_id || hostname();

// Ollama watchdog: only run on machines that are actually meant to HOST Ollama.
// On a machine that just talks to a remote Ollama, a local watchdog does nothing
// but retry a launch forever. Off via "ollama_watchdog": false in
// pan-client-config.json, or PAN_OLLAMA_WATCHDOG=0.
const OLLAMA_WATCHDOG = config.ollama_watchdog !== false && process.env.PAN_OLLAMA_WATCHDOG !== '0';

// ── Ollama watchdog decision (pure) ── BEGIN ─────────────────────────────────
// Nothing in this block may touch imports, process or the file system: the test
// (service/src/__tests__/pan-client-ollama.test.js) cuts it out of this file and
// runs it on its own, because machines download pan-client.js as ONE file.
//
// Why it exists: on a Linux box where Ollama runs as the systemd service
// `ollama` with OLLAMA_HOST set to a tailnet address only (for example
// 100.64.0.10:11434), a probe of 127.0.0.1:11434 failed, so the watchdog took
// Ollama for dead and started a SECOND `ollama serve` on 127.0.0.1 as the login
// user, with its own model store. Models were then pulled into the wrong store.
// Now: when systemd runs Ollama, systemd restarts it and the watchdog stays out,
// and the probe asks the address the service really listens on.

// OLLAMA_HOST as Ollama itself reads it -> the base URL to ask.
// "", "0.0.0.0", "::" (listen everywhere) are asked on 127.0.0.1.
// Default port 11434; an explicit http:// with no port means 80, https:// 443.
function ollamaBaseFromHost(value) {
  let v = String(value ?? '').trim().replace(/^["']|["']$/g, '');
  let scheme = 'http';
  let defPort = '11434';
  const m = v.match(/^(https?):\/\//i);
  if (m) {
    scheme = m[1].toLowerCase();
    defPort = scheme === 'https' ? '443' : '80';
    v = v.slice(m[0].length);
  }
  v = v.replace(/\/.*$/, '');
  let host = v;
  let port = '';
  const bracketed = v.match(/^\[([^\]]*)\](?::(\d*))?$/);
  if (bracketed) { host = bracketed[1]; port = bracketed[2] || ''; }
  else if ((v.match(/:/g) || []).length === 1) { [host, port] = v.split(':'); }
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') host = '127.0.0.1';
  if (host.includes(':')) host = `[${host}]`;
  return `${scheme}://${host}:${port || defPort}`;
}

// `systemctl show ollama.service --property=...` output -> { Key: value }.
// Environment is split into its own map; systemd quotes an assignment that
// holds spaces ("A=b c").
function parseSystemdShow(text) {
  const out = { env: {} };
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const key = line.slice(0, i);
    const val = line.slice(i + 1);
    if (key === 'Environment') {
      for (const tok of val.match(/"[^"]*"|\S+/g) || []) {
        const a = tok.replace(/^"|"$/g, '');
        const j = a.indexOf('=');
        if (j > 0) out.env[a.slice(0, j)] = a.slice(j + 1);
      }
    } else {
      out[key] = val;
    }
  }
  return out;
}

// What the watchdog may do on this machine, and where Ollama answers.
//   platform    - os.platform()
//   flagOn      - "ollama_watchdog" not false and PAN_OLLAMA_WATCHDOG not '0'
//   unit        - parseSystemdShow() of the ollama unit, or null (none / no systemd)
//   processHost - this process's own OLLAMA_HOST (what a watchdog-started serve binds)
// Returns { restart, pullModels, systemd, base, reason }.
function decideOllamaWatchdog({ platform, flagOn, unit, processHost }) {
  const ufs = String(unit?.UnitFileState || '');
  const active = String(unit?.ActiveState || '');
  const systemd = platform !== 'win32' && !!unit && unit.LoadState === 'loaded' &&
    (/^enabled/.test(ufs) || ['active', 'activating', 'reloading'].includes(active));
  const base = ollamaBaseFromHost(systemd ? unit.env?.OLLAMA_HOST : processHost);
  let reason;
  if (!flagOn) reason = 'off in config (ollama_watchdog false or PAN_OLLAMA_WATCHDOG=0)';
  else if (systemd) reason = `systemd runs ollama (${ufs || 'unit'}, ${active || 'unknown'}); systemd restarts it`;
  else reason = 'on';
  return { restart: flagOn && !systemd, pullModels: flagOn, systemd, base, reason };
}
// ── Ollama watchdog decision (pure) ── END ───────────────────────────────────

// ── Machine watch decisions (pure) ── BEGIN ──────────────────────────────────
// Board 1196 (the owner, Dec 1): the client keeps its own small log on this machine and tells the
// hub only when something happens. These rules decide what counts; the test runs them alone
// (service/src/__tests__/pan-client-watch.test.js), so nothing here may use an import.

/** ProDesk 2 and 3 are left out of everything ΠAN does (the owner, Dec 1). */
function watchLeftOut(...names) {
  return names.some((n) => /pro\s*-?desk\s*-?[23](?:[^0-9]|$)/i.test(String(n || '')));
}

/** Memory nearly full: under 8% free, or under 1 GB free. */
function memoryLow(freeMb, totalMb) {
  if (!(totalMb > 0)) return false;
  return freeMb < 1024 || freeMb / totalMb < 0.08;
}

/**
 * Drives nearly full: under 15 GB free, or under 10% free but never more than 50 GB. A 4 TB drive
 * with 360 GB free is under 10% and is not nearly full (the G16's F:, Dec 1, a false warning).
 * drives: [{ name, freeGb, totalGb }].
 */
function drivesLow(drives) {
  return (drives || []).filter((d) => d.totalGb >= 4 && d.freeGb < Math.max(15, Math.min(d.totalGb * 0.10, 50)));
}

/**
 * Programs that look like a leak or a leftover. seen: { "name|pid": [{ at, mb }, ...] } oldest first.
 * Growing: up 3 GB or more within 6 h and now at 4 GB or more. Holding: 8 GB or more for 3 days.
 * keep: names he marked as normal on this machine.
 */
function programsToWarn(seen, now, keep = []) {
  const out = [];
  const keepSet = new Set((keep || []).map((k) => String(k).toLowerCase()));
  for (const [key, samples] of Object.entries(seen || {})) {
    const name = key.split('|')[0];
    if (!samples?.length || keepSet.has(name.toLowerCase())) continue;
    const last = samples[samples.length - 1];
    if (now - last.at > 2 * 3600_000) continue;   // gone or not seen lately
    const within = samples.filter((s) => now - s.at <= 6 * 3600_000);
    const low = Math.min(...within.map((s) => s.mb));
    if (last.mb >= 4096 && last.mb - low >= 3072) { out.push({ key, name, kind: 'growing', mb: last.mb, grew: last.mb - low }); continue; }
    const first = samples[0];
    if (last.mb >= 8192 && samples.every((s) => s.mb >= 8192) && now - first.at >= 72 * 3600_000) out.push({ key, name, kind: 'holding', mb: last.mb, days: Math.floor((now - first.at) / 86_400_000) });
  }
  return out;
}

/** The machine was off or frozen when the log has a gap longer than 3 log steps (and 10 min). */
function downGap(lastAt, now, stepMs) {
  if (lastAt == null || !Number.isFinite(lastAt)) return null;
  const gap = now - lastAt;
  return gap > Math.max(3 * stepMs, 10 * 60_000) ? { from: lastAt, to: now, minutes: Math.round(gap / 60_000) } : null;
}

function gb(mb) { return mb >= 10240 ? `${Math.round(mb / 1024)} GB` : `${(mb / 1024).toFixed(1)} GB`; }
// ── Machine watch decisions (pure) ── END ────────────────────────────────────

// The live plan, read again every 5 minutes so a unit enabled or removed later
// is picked up without restarting pan-client.
let _ollamaPlan = null;
let _ollamaPlanAt = 0;
function readSystemdOllamaUnit() {
  if (IS_WINDOWS) return null;
  try {
    const out = execFileSync('systemctl',
      ['show', 'ollama.service', '--property=LoadState,UnitFileState,ActiveState,Environment'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return parseSystemdShow(out);
  } catch { return null; } // no systemd (macOS, containers) or no such unit
}
function ollamaPlan() {
  if (_ollamaPlan && Date.now() - _ollamaPlanAt < 5 * 60 * 1000) return _ollamaPlan;
  const plan = decideOllamaWatchdog({
    platform: PLATFORM,
    flagOn: OLLAMA_WATCHDOG,
    unit: readSystemdOllamaUnit(),
    processHost: process.env.OLLAMA_HOST,
  });
  if (!_ollamaPlan || _ollamaPlan.reason !== plan.reason || _ollamaPlan.base !== plan.base) {
    console.log(`[Watchdog] Ollama at ${plan.base}; restart ${plan.restart ? 'on' : 'off'} (${plan.reason})`);
  }
  _ollamaPlan = plan;
  _ollamaPlanAt = Date.now();
  return plan;
}

if (!HUB_WS) {
  console.error('PAN Client: --hub <ws://hub:7777> is required');
  process.exit(1);
}
if (!TOKEN) {
  console.error('PAN Client: --token <invite-token> is required');
  process.exit(1);
}

// Persist config for future runs
config.hub_ws = HUB_WS;
config.token  = TOKEN;
config.name   = NAME;
config.device_id = DEVICE_ID;
saveConfig();

// ── Capabilities ─────────────────────────────────────────────────────────────
// Static base — known at startup, never changes.
const staticCapabilities = [];
if (IS_WINDOWS) staticCapabilities.push('windows', 'powershell', 'cmd');
if (PLATFORM === 'linux') staticCapabilities.push('linux', 'bash');
if (PLATFORM === 'darwin') staticCapabilities.push('macos', 'bash');
staticCapabilities.push('shell_exec', 'open_app', 'open_url', 'notification', 'tts_speak', 'screenshot', 'audio_capture');

// Live capabilities — refreshed by probeCapabilities() every CAP_REFRESH_MS.
// Format examples: 'audio', 'audio:bluetooth', 'bt:wh-1000xm5', 'display:2',
// 'display:projector', 'speakers'. smart-router.js scoreDevice() does substring
// matching (caps.some(c => c.includes('projector'))), so naming is forgiving.
let liveCapabilities = [];
const CAP_REFRESH_MS = 5 * 60_000;

// The combined set that gets POSTed to /api/v1/client/register.
function getAllCapabilities() {
  // De-dupe while preserving order
  return Array.from(new Set([...staticCapabilities, ...liveCapabilities]));
}

// Back-compat: some code paths still reference `capabilities` directly.
const capabilities = new Proxy([], {
  get(_, prop) {
    const arr = getAllCapabilities();
    if (prop === 'length') return arr.length;
    if (prop === Symbol.iterator) return arr[Symbol.iterator].bind(arr);
    if (typeof prop === 'string' && /^\d+$/.test(prop)) return arr[Number(prop)];
    return arr[prop];
  },
});

// ── Capability probes (per-OS) ────────────────────────────────────────────────
function _ps(script, timeoutMs = 4000) {
  try {
    const out = execSync(
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${script.replace(/"/g, '\\"')}"`,
      { timeout: timeoutMs, windowsHide: true, stdio: 'pipe' }
    ).toString();
    return out;
  } catch {
    return '';
  }
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function probeCapabilitiesWindows() {
  const caps = new Set();

  // Bluetooth radio + paired/active devices (radios show too; paired audio
  // devices typically appear as AudioEndpoint, not Bluetooth class)
  const bt = _ps(`Get-PnpDevice -Class Bluetooth -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName`);
  for (const line of bt.split(/\r?\n/)) {
    const name = line.trim();
    if (!name) continue;
    const slug = slugify(name);
    if (slug) caps.add(`bt:${slug}`);
  }

  // Audio endpoints — speakers, headphones, microphones. We DON'T pre-filter
  // in PowerShell (escape rules are brittle); categorize in JS by name.
  const audio = _ps(`Get-PnpDevice -Class AudioEndpoint -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName`);
  let speakerCount = 0, micCount = 0;
  for (const line of audio.split(/\r?\n/)) {
    const name = line.trim();
    if (!name) continue;
    const slug = slugify(name);
    const isOut = /speaker|headphone|headset|output|hdmi/i.test(name);
    const isIn  = /microphone|\bmic\b|input/i.test(name);
    if (isOut && slug) { speakerCount++; caps.add(`speakers:${slug}`); }
    if (isIn && slug)  { micCount++;     caps.add(`mic:${slug}`); }
    if (/bluetooth|airpods|wh-1000|jbl|bose|sony|sonos|beats/i.test(name)) caps.add('audio:bluetooth');
  }
  if (speakerCount > 0) { caps.add('audio'); caps.add('speakers'); }
  if (micCount > 0) caps.add('mic');

  // Displays — active monitors only (Availability=3 means "running on full power")
  const displays = _ps(`Get-CimInstance -ClassName Win32_DesktopMonitor -ErrorAction SilentlyContinue | Where-Object { $_.Availability -eq 3 } | Select-Object -ExpandProperty Name`);
  const displayLines = displays.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (displayLines.length > 0) {
    caps.add('display');
    caps.add(`display:${displayLines.length}`);
    for (const d of displayLines) {
      if (/projector/i.test(d)) caps.add('display:projector');
      if (/\btv\b|television/i.test(d)) { caps.add('tv'); caps.add('hdmi'); }
    }
  }

  // GPU / external-display adapters
  const gpu = _ps(`Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name`);
  if (gpu.trim()) {
    caps.add('video');
    if (/displaylink|usb mobile monitor/i.test(gpu)) caps.add('display:external');
    if (/nvidia|geforce|rtx|gtx/i.test(gpu)) caps.add('gpu:nvidia');
  }

  return Array.from(caps);
}

// ── Hardware (the hub's Models tab lists every machine ΠAN can run models on, 2026-11-22) ──────
// Graphics cards with their memory, AI chips (NPUs), processor, memory, home network addresses.
// Read once at start and with each capability refresh; sent with every register.
let hardware = null;
function _run(cmd, timeoutMs = 4000) {
  try { return execSync(cmd, { timeout: timeoutMs, windowsHide: true, stdio: 'pipe' }).toString(); } catch { return ''; }
}
function probeHardware() {
  const gpus = [];
  // NVIDIA's own tool has the real card memory (Windows caps AdapterRAM at 4 GB).
  for (const line of _run('nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits').split(/\r?\n/)) {
    const [name, mb] = line.split(',').map(x => x.trim());
    if (name) gpus.push({ name, vram_mb: Number(mb) || 0 });
  }
  const npus = [];
  const skip = /basic display|basic render|parsec|virtual|remote|displaylink|mirage|idd/i;
  if (IS_WINDOWS) {
    for (const line of _ps(`Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + '|' + $_.AdapterRAM }`).split(/\r?\n/)) {
      const [name, bytes] = line.split('|').map(x => (x || '').trim());
      if (!name || skip.test(name) || (/nvidia/i.test(name) && gpus.length)) continue;
      const mb = Math.round((Number(bytes) || 0) / 1048576);
      gpus.push({ name, vram_mb: mb >= 1024 ? mb : 0 });
    }
    // Windows 11 lists NPUs (Intel AI Boost, AMD Ryzen AI, Qualcomm Hexagon) as compute accelerators.
    for (const line of _ps(`Get-PnpDevice -Class ComputeAccelerator -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName`).split(/\r?\n/)) {
      if (line.trim()) npus.push(line.trim());
    }
  } else if (PLATFORM === 'linux') {
    if (!gpus.length) {
      for (const line of _run('lspci').split(/\n/)) {
        const m = /(?:VGA compatible controller|3D controller|Display controller):\s*(.+)$/i.exec(line);
        if (m && !skip.test(m[1])) gpus.push({ name: m[1].trim(), vram_mb: 0 });
      }
    }
    // An NPU driver (intel_vpu, amdxdna) shows up as /sys/class/accel.
    for (const dev of _run('ls /sys/class/accel 2>/dev/null').split(/\s+/).filter(Boolean)) {
      const drv = _run(`basename "$(readlink -f /sys/class/accel/${dev}/device/driver)"`).trim();
      npus.push(drv === 'intel_vpu' ? 'Intel NPU' : drv === 'amdxdna' ? 'AMD Ryzen AI NPU' : `AI chip (${drv || dev})`);
    }
  }
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  }
  const c = cpus();
  hardware = { gpus, npus, cpu: c[0]?.model?.trim() || '', cores: c.length, ram_gb: Math.round(totalmem() / 1073741824), ips };
  return hardware;
}

async function probeCapabilities() {
  try {
    let probed = [];
    if (IS_WINDOWS) probed = probeCapabilitiesWindows();
    try { probeHardware(); } catch {}
    // macOS + Linux stubbed for v1 — they remain on the static base set.
    liveCapabilities = probed;
    return probed;
  } catch (e) {
    console.warn('[PAN Client] probeCapabilities failed:', e.message);
    return [];
  }
}

async function refreshCapabilitiesAndReregister() {
  await probeCapabilities();
  try {
    await httpRegister();
    console.log(`[PAN Client] caps refreshed (${liveCapabilities.length} live): ${liveCapabilities.slice(0, 6).join(', ')}${liveCapabilities.length > 6 ? '…' : ''}`);
  } catch (e) {
    // non-fatal — next heartbeat will retry
  }
}

// ── HTTP registration (works through Cloudflare tunnel) ──────────────────────
const HUB_HTTP = config.hub_http || HUB_WS.replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');
// Jobs from the computer pool (job-runner.js): started once at launch, whichever way the client connects;
// it asks the hub for work every 30 s.
setTimeout(() => {
  let idleCache = { at: 0, v: null };
  const idleNow = () => { if (Date.now() - idleCache.at > 8000) idleCache = { at: Date.now(), v: getIdleSeconds() }; return idleCache.v; };
  startJobRunner({ hubHttp: HUB_HTTP, deviceId: DEVICE_ID, config, idle: idleNow,
    machineStatus: () => machineStatusCached({ config, idle: getIdleSeconds }),
    uploadFile: (local_path, path) => new Promise((res) => cmdResultPut({ local_path, path }, (ok, err) => res(ok ? { ok: true } : { ok: false, error: err }))),
    log: (m) => console.log(m) });
}, 5000);


// ── Service-state self-detection (#497) ──────────────────────────────────────
// Probe how the OS launched us. Cached for 60s so we don't shell out on every
// heartbeat. Returns { service_state, service_manager } where:
//   service_state:   'system' (boot-time) | 'user' (login-time) | 'manual' | 'none'
//   service_manager: 'nssm' | 'schtasks' | 'launchd-daemon' | 'launchd-agent'
//                  | 'systemd-system' | 'systemd-user' | null
let _svcCache = null;
let _svcCacheAt = 0;
const SVC_CACHE_MS = 60_000;

function detectServiceState() {
  if (_svcCache && Date.now() - _svcCacheAt < SVC_CACHE_MS) return _svcCache;
  let state = 'manual', manager = null;
  try {
    if (IS_WINDOWS) {
      // 1. Real Windows service via nssm or sc — boot-time
      try {
        const out = execSync('sc query PAN-Client', { timeout: 2000, windowsHide: true, stdio: 'pipe' }).toString();
        if (/STATE\s*:\s*\d+\s*RUNNING/i.test(out)) {
          state = 'system';
          // Distinguish nssm from native sc by the binary path
          try {
            const cfg = execSync('sc qc PAN-Client', { timeout: 2000, windowsHide: true, stdio: 'pipe' }).toString();
            manager = /nssm/i.test(cfg) ? 'nssm' : 'sc';
          } catch { manager = 'sc'; }
        }
      } catch {}
      // 2. Scheduled Task at logon — user-session
      if (state === 'manual') {
        try {
          const out = execSync('schtasks /Query /TN "PAN-Client" /FO LIST', { timeout: 2000, windowsHide: true, stdio: 'pipe' }).toString();
          if (/Status:\s*(Running|Ready)/i.test(out)) { state = 'user'; manager = 'schtasks'; }
        } catch {}
      }
    } else if (PLATFORM === 'darwin') {
      try {
        const out = execSync('launchctl list | grep -i pan-client || true', { timeout: 2000, stdio: 'pipe' }).toString();
        if (out.trim()) {
          // System LaunchDaemon lives in /Library/LaunchDaemons/, user agent in ~/Library/LaunchAgents/
          const daemon = existsSync('/Library/LaunchDaemons/dev.pan.client.plist');
          state = daemon ? 'system' : 'user';
          manager = daemon ? 'launchd-daemon' : 'launchd-agent';
        }
      } catch {}
    } else if (PLATFORM === 'linux') {
      // System-level unit (root) — boot-time
      try {
        const out = execSync('systemctl is-active pan-client.service 2>/dev/null || true', { timeout: 2000, stdio: 'pipe' }).toString().trim();
        if (out === 'active') { state = 'system'; manager = 'systemd-system'; }
      } catch {}
      // User-level unit — login-time (or boot-time if linger is enabled, but we report 'user' either way)
      if (state === 'manual') {
        try {
          const out = execSync('systemctl --user is-active pan-client.service 2>/dev/null || true', { timeout: 2000, stdio: 'pipe' }).toString().trim();
          if (out === 'active') { state = 'user'; manager = 'systemd-user'; }
        } catch {}
      }
    }
  } catch {}
  _svcCache = { service_state: state, service_manager: manager };
  _svcCacheAt = Date.now();
  return _svcCache;
}

async function httpRegister() {
  const svc = detectServiceState();
  return httpRequest('POST', '/api/v1/client/register',
    { token: TOKEN, device_id: DEVICE_ID, name: NAME,
      platform: PLATFORM, arch: arch(), version: VERSION, capabilities, hostname: hostname(), hardware,
      service_state: svc.service_state, service_manager: svc.service_manager });
}

// timeoutMs guards the connect, not just the response. A hub that is merely
// POWERED OFF does not refuse connections — if it is a Tailscale peer, packets
// are blackholed, so 'error' never fires and Node inherits the OS connect
// timeout (~2 minutes on Linux, per attempt). Measured 2026-08-26 against an
// offline mini-PC: registration sat silent for 95s with zero retries where the
// 5-attempt loop should have given up in 15s. The same stall applies to every
// heartbeat and status poll, so a brief hub blip freezes the client for minutes.
function httpRequest(method, path, body = null, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const mod = HUB_HTTP.startsWith('https') ? https : http;
    const u = new URL(HUB_HTTP + path);
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'User-Agent': 'PAN-Client/1.0' };
    if (bodyStr) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(bodyStr); }
    const req = mod.request({ hostname: u.hostname, port: u.port || (HUB_HTTP.startsWith('https') ? 443 : 80),
      path: u.pathname + u.search, method, headers, rejectUnauthorized: false, timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch { resolve({ status: res.statusCode, body: data }); } });
    });
    req.on('error', reject);
    // destroy(err) surfaces through the 'error' handler above, so the promise
    // rejects instead of hanging until the OS gives up.
    req.on('timeout', () => req.destroy(new Error(`hub did not respond within ${timeoutMs}ms`)));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function httpPollStatus() {
  const r = await httpRequest('GET', `/api/v1/client/status?device_id=${encodeURIComponent(DEVICE_ID)}&token=${encodeURIComponent(TOKEN)}`);
  return r.body;
}

// ── WebSocket connection ─────────────────────────────────────────────────────
let ws = null;
let reconnectTimer = null;
let reconnectDelay = 2000;
let pingTimer = null;
let heartbeatTimer = null;
let connected = false;

// ── Local status file (#) ────────────────────────────────────────────────────
// PAN-tray.ps1 + PAN-status.ps1 (system tray UI installed alongside the client)
// poll this file every 5s to render the icon, tooltip, and status window.
// Disk-based on purpose: no extra port to open, no auth, and survives the
// client crashing — the tray will see a stale mtime and flip to red.
const STATUS_FILE = join(__dirname, 'pan-status.json');
let _lastHeartbeatOkMs = 0;
let _approved = null; // null=unknown, true/false from server
const BOOT_MS = Date.now();
function writeLocalStatus() {
  try {
    const now = Date.now();
    const heartbeatAgeMs = _lastHeartbeatOkMs ? (now - _lastHeartbeatOkMs) : null;
    // Stale if no heartbeat for 2 cycles (60s WS / 40s HTTP). Use 75s as upper bound.
    const heartbeatStale = heartbeatAgeMs !== null && heartbeatAgeMs > 75_000;
    const status = {
      schema: 1,
      pid: process.pid,
      device_id: DEVICE_ID,
      device_name: NAME,
      hub_ws: HUB_WS,
      hub_http: HUB_HTTP,
      version: VERSION,
      platform: PLATFORM,
      connected: !!connected,
      approved: _approved,
      mode: ws ? 'ws' : (connected ? 'http' : 'connecting'),
      last_heartbeat_ok_ms: _lastHeartbeatOkMs || null,
      heartbeat_age_ms: heartbeatAgeMs,
      heartbeat_stale: heartbeatStale,
      uptime_s: Math.round((now - BOOT_MS) / 1000),
      reconnect_delay_ms: reconnectDelay,
      written_at_ms: now,
    };
    writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2));
  } catch {}
}
// Write once immediately, then every 5s. Fast enough for the tray to feel
// responsive; cheap enough to be invisible on disk.
writeLocalStatus();
setInterval(writeLocalStatus, 5000);

// ── Machine watch (board 1196) ───────────────────────────────────────────────
// Its own small log on this machine (machine-watch.log next to this file, a line every 5 min, 3
// days kept), and a word to the hub only when something happens (POST /api/v1/client/event). Off on
// ProDesk 2 and 3, and with "machine_watch": false in pan-client-config.json.
// Watched services, per machine, in the config: "watch_services": [{ "name": "Thread relay",
// "heartbeat_file": "C:\\path\\x.heartbeat", "max_age_min": 10 }]. Programs that are normal there
// and big: "watch_keep": ["ollama", "Memory Compression"].
const WATCH_ON = config.machine_watch !== false && !watchLeftOut(hostname(), NAME, DEVICE_ID);
const WATCH_LOG = join(__dirname, 'machine-watch.log');
const WATCH_STEP_MS = 5 * 60_000;
const watchState = { memLow: false, drives: new Set(), programs: new Set(), services: new Set(), seen: {}, pending: [] };

function watchSend(kind, subject, line, detail = null) {
  watchState.pending.push({ device_id: DEVICE_ID, device_name: NAME, kind, subject, line, detail });
  if (watchState.pending.length > 20) watchState.pending.shift();
  watchFlush();
}
let _watchFlushing = false;
async function watchFlush() {
  if (_watchFlushing) return;
  _watchFlushing = true;
  try {
    while (watchState.pending.length) {
      try {
        const r = await httpRequest('POST', '/api/v1/client/event', watchState.pending[0]);
        if (r.status >= 500) return;            // the hub is busy: next tick
        watchState.pending.shift();             // sent, or refused for good (4xx)
      } catch { return; }                       // hub not reachable: next tick
    }
  } finally { _watchFlushing = false; }
}

function watchLogLine(obj) {
  try {
    let text = existsSync(WATCH_LOG) ? readFileSync(WATCH_LOG, 'utf8') : '';
    text += JSON.stringify(obj) + '\n';
    const lines = text.split('\n').filter(Boolean);
    if (lines.length > 900) text = lines.slice(-864).join('\n') + '\n';   // 3 days of 5 min lines
    writeFileSync(WATCH_LOG, text);
  } catch {}
}
function watchLastLine() {
  try {
    const lines = readFileSync(WATCH_LOG, 'utf8').split('\n').filter(Boolean);
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch { return null; }
}

function topPrograms() {
  try {
    if (IS_WINDOWS) {
      const ps = "Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name,Id,@{n='mb';e={[int]($_.WS/1MB)}} | ConvertTo-Json -Compress";
      const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 20_000, encoding: 'utf8' });
      const a = JSON.parse(out);
      return (Array.isArray(a) ? a : [a]).map((p) => ({ name: p.Name, pid: p.Id, mb: p.mb }));
    }
    const out = execSync('ps -eo pid,comm,rss --sort=-rss | head -9', { timeout: 10_000, encoding: 'utf8' });
    return out.split('\n').slice(1).filter(Boolean).map((l) => l.trim().split(/\s+/))
      .map(([pid, name, rss]) => ({ name, pid: Number(pid), mb: Math.round(Number(rss) / 1024) }));
  } catch { return []; }
}

function drivesNow() {
  const out = [];
  if (!_fsMod?.statfsSync) return out;
  const roots = IS_WINDOWS
    ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((r) => existsSync(r))
    : ['/', '/home', ...(config.watch_drives || [])];
  const sizes = new Set();
  for (const r of roots) {
    try {
      const s = _fsMod.statfsSync(r);
      const totalGb = (s.blocks * s.bsize) / 1024 ** 3, freeGb = (s.bavail * s.bsize) / 1024 ** 3;
      const key = `${Math.round(totalGb)}|${Math.round(freeGb)}`;
      if (!IS_WINDOWS && sizes.has(key)) continue;   // /home on the same disk as /
      sizes.add(key);
      out.push({ name: IS_WINDOWS ? r.slice(0, 2) : r, freeGb: Math.round(freeGb * 10) / 10, totalGb: Math.round(totalGb) });
    } catch {}
  }
  return out;
}
let _fsMod = null;
import('fs').then((m) => { _fsMod = m; }).catch(() => {});

function whyDown(fromMs) {
  if (!IS_WINDOWS) return '';
  try {
    const since = new Date(fromMs - 60_000).toISOString();
    const ps = `Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,1074; StartTime='${since}'} -MaxEvents 5 -ErrorAction SilentlyContinue | Select-Object Id | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 20_000, encoding: 'utf8' }).trim();
    if (!out) return '';
    const parsed = JSON.parse(out);
    const ids = (Array.isArray(parsed) ? parsed : [parsed]).map((e) => e.Id);
    if (ids.includes(41) || ids.includes(6008)) return 'Windows says it stopped without shutting down cleanly (a freeze, a crash or the power).';
    if (ids.includes(1074)) return 'Windows says it was shut down or restarted on purpose.';
    return '';
  } catch { return ''; }
}

function watchMemory() {
  const total = Math.round(totalmem() / 1048576), free = Math.round(freemem() / 1048576);
  const low = memoryLow(free, total);
  if (low && !watchState.memLow) {
    const top = topPrograms().slice(0, 4);
    watchSend('memory_low', '', `Memory nearly full: ${gb(free)} free of ${gb(total)}.${top.length ? ` Biggest: ${top.map((p) => `${p.name} ${gb(p.mb)}`).join(', ')}.` : ''}`,
      { free_mb: free, total_mb: total, top });
  } else if (!low && watchState.memLow) {
    watchSend('ok', 'memory_low:', `Memory fine again: ${gb(free)} free.`);
  }
  watchState.memLow = low;
}

function watchServices() {
  for (const s of config.watch_services || []) {
    let dead = false, why = '';
    try {
      if (s.heartbeat_file) {
        const age = existsSync(s.heartbeat_file) && _fsMod ? (Date.now() - _fsMod.statSync(s.heartbeat_file).mtimeMs) / 60_000 : Infinity;
        if (age > (s.max_age_min || 15)) { dead = true; why = age === Infinity ? 'its heartbeat file is missing' : `no heartbeat for ${Math.round(age)} min`; }
      }
    } catch {}
    const name = String(s.name || s.heartbeat_file || 'a service');
    if (dead && !watchState.services.has(name)) watchSend('service_down', name, `${name} looks dead: ${why}.`);
    if (!dead && watchState.services.has(name)) watchSend('ok', `service_down:${name}`, `${name} is running again.`);
    if (dead) watchState.services.add(name); else watchState.services.delete(name);
  }
}

function watchSlow() {
  const now = Date.now();
  const low = drivesLow(drivesNow());
  const names = new Set(low.map((d) => d.name));
  for (const d of low) if (!watchState.drives.has(d.name)) watchSend('disk_low', d.name, `Drive ${d.name} is nearly full: ${d.freeGb} GB free of ${d.totalGb} GB.`, d);
  for (const n of watchState.drives) if (!names.has(n)) watchSend('ok', `disk_low:${n}`, `Drive ${n} has room again.`);
  watchState.drives = names;
  // Programs: a sample every 30 min, about 3 days kept per program.
  for (const p of topPrograms()) {
    const key = `${p.name}|${p.pid}`;
    (watchState.seen[key] = watchState.seen[key] || []).push({ at: now, mb: p.mb });
    if (watchState.seen[key].length > 160) watchState.seen[key].shift();
  }
  for (const [k, v] of Object.entries(watchState.seen)) if (now - v[v.length - 1].at > 6 * 3600_000) delete watchState.seen[k];
  for (const w of programsToWarn(watchState.seen, now, config.watch_keep || [])) {
    if (watchState.programs.has(w.key)) continue;
    watchState.programs.add(w.key);
    watchSend('process_growing', w.name, w.kind === 'growing'
      ? `${w.name} has grown to ${gb(w.mb)} (up ${gb(w.grew)} in a few hours); it may be leaking.`
      : `${w.name} has held ${gb(w.mb)} for ${w.days} days; a leftover?`, w);
  }
}

if (WATCH_ON) {
  // Was it off or frozen since its last log line? Told once, at start.
  setTimeout(() => {
    const last = watchLastLine();
    const gap = downGap(last?.at, Date.now(), WATCH_STEP_MS);
    if (gap) {
      const t = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      const why = whyDown(gap.from);
      watchSend('was_down', '', `Was off or not running from ${t(gap.from)} to ${t(gap.to)} (${gap.minutes} min).${why ? ' ' + why : ''}${last?.mem_free_mb != null ? ` Memory before it: ${gb(last.mem_free_mb)} free.` : ''}`,
        { ...gap, last });
    }
    watchLogLine({ at: Date.now(), mem_free_mb: Math.round(freemem() / 1048576), mem_total_mb: Math.round(totalmem() / 1048576), start: true });
  }, 30_000).unref?.();
  setInterval(() => { watchMemory(); watchServices(); watchFlush(); }, 60_000).unref?.();
  setInterval(() => watchLogLine({ at: Date.now(), mem_free_mb: Math.round(freemem() / 1048576), mem_total_mb: Math.round(totalmem() / 1048576) }), WATCH_STEP_MS).unref?.();
  setTimeout(() => { watchSlow(); setInterval(watchSlow, 30 * 60_000).unref?.(); }, 2 * 60_000).unref?.();
}

function getWsUrl() {
  const url = new URL(HUB_WS.replace(/^http/, 'ws'));
  url.pathname = '/ws/client';
  url.searchParams.set('token', TOKEN);
  url.searchParams.set('device_id', DEVICE_ID);
  return url.toString();
}

function connect() {
  const url = getWsUrl();
  console.log(`[PAN Client] Connecting to ${HUB_WS}...`);

  ws = new WebSocket(url, {
    handshakeTimeout: 10000,
    // Allow self-signed certs on local Tailscale
    rejectUnauthorized: false,
  });

  ws.on('open', () => {
    connected = true;
    reconnectDelay = 2000;
    console.log(`[PAN Client] Connected ✓ (${NAME} / ${DEVICE_ID})`);

    // Send registration immediately
    {
      const svc = detectServiceState();
      send({ type: 'register', device_id: DEVICE_ID, name: NAME, version: VERSION,
             platform: PLATFORM, arch: arch(), capabilities,
             hostname: hostname(), token: TOKEN, hardware,
             service_state: svc.service_state, service_manager: svc.service_manager });
    }

    // Heartbeat every 30s
    heartbeatTimer = setInterval(sendHeartbeat, 30_000);


    // Ping every 15s to keep the connection alive through NAT
    pingTimer = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) ws.ping();
    }, 15_000);
  });

  ws.on('message', async (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    await handleCommand(msg);
  });

  ws.on('close', (code, reason) => {
    connected = false;
    clearInterval(heartbeatTimer);
    clearInterval(pingTimer);
    console.log(`[PAN Client] Disconnected (${code}) — reconnecting in ${reconnectDelay / 1000}s`);
    scheduleReconnect();
  });

  ws.on('error', (err) => {
    console.error(`[PAN Client] WS error: ${err.message}`);
    // 'close' fires after 'error' — reconnect handled there
  });
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    connect();
    reconnectDelay = Math.min(reconnectDelay * 1.5, 30_000);
  }, reconnectDelay);
}

function send(obj) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function probeServices() {
  // Ask the address Ollama really listens on (systemd unit's OLLAMA_HOST, or
  // this process's), not a fixed localhost: a tailnet-only service never
  // answers on 127.0.0.1.
  const base = ollamaPlan().base;
  const port = Number(new URL(base).port) || 11434;
  const entry = (status, models = []) => ({ name: 'ollama', port, status, url: base, modelCount: models.length, models });
  return new Promise((resolve) => {
    let body = '';
    const req = (base.startsWith('https:') ? https : http).get(`${base}/api/tags`, { timeout: 3000 }, (res) => {
      res.on('data', d => { body += d; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve([entry('up', (data.models || []).map(m => m.name))]);
        } catch {
          resolve([entry('up')]);
        }
      });
    });
    req.on('error', () => resolve([entry('down')]));
    req.on('timeout', () => { req.destroy(); resolve([entry('down')]); });
  });
}

// ── Local Claude Control ──────────────────────────────────────────────────────
// User design 2026-06-09: every pan-client machine should host its OWN Claude
// Code session so it can build a per-machine profile (favorites, file paths,
// app-launch habits) over time. The Hub already runs claude-control via the
// node-pty PTY in service/src/claude-control.js. Here we mirror the API
// without the native-build hassle by using `claude --print --continue` —
// Claude Code's documented persistent-session mode. Each pan-client machine's
// session lives in its own Claude Code memory store.
//
// API surface (mirrors server-side claude-control.js):
//   _initLocalClaude()          probe binary, start fresh session
//   sendToLocalClaude(text)     run one turn, capture output (returns Promise<string|null>)
//   getLocalClaudeStatus()      { available, version, last_send_at, sends, last_error }
//
// Failure handling: if `claude` isn't on PATH, sets _claude.available=false
// and the heartbeat just reports it. The hub-side router checks the flag
// before dispatching a `send_to_local_claude` command to this client.

const _claude = {
  available:      false,
  binPath:        null,
  version:        null,
  hasSession:     false,   // false until first --print succeeds; then --continue
  lastSendAt:     0,
  sends:          0,
  lastError:      null,
  recentOutput:   '',      // last successful Claude reply (≤4 KB)
  // Concurrency guard — Claude Code can crash if two --continue calls overlap
  // because they fight for the same session lock. Queue serial.
  busy:           false,
};

async function _probeBinary(file, args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let out = '', err = '', settled = false;
    try {
      // shell:true on Windows so .cmd / .bat shims execute through cmd.exe
      // — direct spawn of a .cmd file produces ENOENT / EINVAL on some Node
      // versions. Cost is negligible for one-shot probes.
      const p = spawn(file, args, { windowsHide: true, shell: IS_WINDOWS });
      p.stdout?.on('data', d => out += d.toString());
      p.stderr?.on('data', d => err += d.toString());
      p.on('close', (code) => { if (!settled) { settled = true; resolve({ ok: code === 0, stdout: out.trim(), stderr: err.trim() }); } });
      p.on('error', () => { if (!settled) { settled = true; resolve({ ok: false, stdout: out, stderr: err || 'spawn error' }); } });
      setTimeout(() => { if (!settled) { try { p.kill(); } catch {} settled = true; resolve({ ok: false, stdout: out, stderr: 'timeout' }); } }, timeoutMs);
    } catch (e) { resolve({ ok: false, stdout: '', stderr: e.message }); }
  });
}

async function _initLocalClaude() {
  // Resolve binary once at startup. On Windows it's typically claude.cmd via
  // npm/nvm; on POSIX it's `claude` on PATH. The probe doubles as a version
  // check so the heartbeat can show what version each client is running.
  const probe = await _probeBinary(IS_WINDOWS ? 'where' : 'which', ['claude']);
  if (!probe.ok || !probe.stdout) {
    _claude.available = false;
    _claude.lastError = 'claude not on PATH';
    console.log('[ClaudeControl] not available — claude binary not on PATH');
    _retryLocalClaude();
    return;
  }
  // `where claude` on Windows returns multiple paths — typically the Unix
  // shell shim ('C:\nvm4w\nodejs\claude' with no extension) FIRST, then
  // the executable wrapper ('claude.cmd' / '.bat' / '.ps1' / '.exe').
  // Native node spawn() can't run the shim, so pick the executable suffix
  // explicitly. Order of preference matches what cmd.exe's PATHEXT defaults to.
  const candidates = probe.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (IS_WINDOWS) {
    const exts = ['.cmd', '.bat', '.exe', '.ps1'];
    const exec = candidates.find(p => exts.some(e => p.toLowerCase().endsWith(e)))
              || candidates[0]; // fall back if nothing matched (e.g. portable install)
    _claude.binPath = exec;
  } else {
    _claude.binPath = candidates[0];
  }
  // Version check via `claude --version`. If this errors, we still report
  // available=false rather than silently letting send calls explode.
  // 20 s: right after a restart on a busy PC the first `claude --version` took over 5 s and the
  // client then said Claude was missing until its next restart (G16, Nov 26).
  const ver = await _probeBinary(_claude.binPath, ['--version'], 20_000);
  if (ver.ok) {
    _claude.version = ver.stdout || ver.stderr || 'unknown';
    _claude.available = true;
    console.log(`[ClaudeControl] available — ${_claude.binPath} (${_claude.version})`);
  } else {
    _claude.available = false;
    _claude.lastError = `version probe failed at ${_claude.binPath}: ${ver.stderr}`;
    console.warn(`[ClaudeControl] version probe failed at ${_claude.binPath}:`, ver.stderr);
    _retryLocalClaude();
  }
}

// A failed probe is tried again every 5 minutes, so Claude installed later, or a slow first start,
// does not leave this PC without it until the client restarts.
let _claudeRetry = null;
function _retryLocalClaude() {
  if (_claudeRetry) return;
  _claudeRetry = setTimeout(() => {
    _claudeRetry = null;
    _initLocalClaude().catch(e => console.warn('[ClaudeControl] retry failed:', e.message));
  }, 5 * 60_000);
  _claudeRetry.unref?.();
}

function sendToLocalClaude(text, timeoutMs = 180_000) {
  // 180s default — first call has no --continue and cold-starts a fresh
  // Claude Code session which can take 30-90s. Subsequent calls reuse
  // the session via --continue and typically return in 5-15s, but the
  // ceiling has to accommodate the cold start.
  return new Promise((resolve) => {
    if (!_claude.available) return resolve({ ok: false, error: 'claude not available on this host' });
    if (_claude.busy) return resolve({ ok: false, error: 'busy — previous send still in flight' });
    if (typeof text !== 'string' || !text.trim().length) return resolve({ ok: false, error: 'empty text' });

    _claude.busy = true;
    // `claude --print` runs a single non-interactive turn. `--continue` reuses
    // the most recent session so context (CLAUDE.md, prior decisions, learned
    // file paths, etc.) carries forward turn-to-turn — that's the "profile"
    // building up on this specific machine over time.
    //
    // Pass the prompt via stdin (NOT as a positional arg) — multi-word
    // prompts with shell:true on Windows get tokenized by cmd.exe and the
    // call hangs forever waiting on the wrong shape. stdin is universally
    // safe and matches how voice-call utterances flow naturally.
    const args = ['--print'];
    if (_claude.hasSession) args.push('--continue');

    // Windows spawn quirks (CVE-2024-27980 fallout):
    //   - shell:false + direct .cmd path → EINVAL on Node 20+
    //   - shell:true → cmd.exe owns stdin, proc.stdin.write() goes to cmd
    //     which discards it
    // Workaround: dump the prompt to a tmp file, then shell:true with
    // input redirection (`< tmpfile`). cmd.exe handles the redirect into
    // claude.cmd's stdin and everything threads through cleanly.
    // Use a fixed-location tmp dir under Public so it works equally well
    // whether pan-client runs as SYSTEM (Windows Service) or a normal user.
    // SYSTEM's os.tmpdir() resolves to a Windows service-specific path that
    // cmd.exe under shell:true couldn't always read back via `type`.
    const baseTmp = IS_WINDOWS ? 'C:\\Users\\Public\\pan-claude-tmp' : os.tmpdir();
    try { mkdirSync(baseTmp, { recursive: true }); } catch {}
    const promptFile = join(baseTmp, `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
    let stdout = '', stderr = '', settled = false;
    let proc;
    try {
      writeFileSync(promptFile, text, 'utf8');
      // type tmpfile | claude.cmd --print [--continue]
      // Path NOT quoted on Windows — cmd.exe under shell:true mishandles
      // double-quotes around a single token even when there are no spaces,
      // resulting in "command not recognised". The nvm4w install path
      // (default) has no spaces so this is safe. If a future install path
      // contains spaces, we'd need 8.3 short-name resolution.
      const cmdLine = IS_WINDOWS
        ? `type "${promptFile}" | ${_claude.binPath} ${args.join(' ')}`
        : `cat "${promptFile}" | "${_claude.binPath}" ${args.join(' ')}`;
      console.log('[ClaudeControl] spawn cmdLine:', cmdLine);
      proc = spawn(cmdLine, { windowsHide: true, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      _claude.busy = false;
      _claude.lastError = `spawn failed: ${e.message}`;
      return resolve({ ok: false, error: _claude.lastError });
    }
    proc.stdout?.on('data', d => stdout += d.toString());
    proc.stderr?.on('data', d => stderr += d.toString());
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      try { unlinkSync(promptFile); } catch {}
      _claude.busy = false;
      _claude.lastSendAt = Date.now();
      _claude.sends += 1;
      if (code !== 0) {
        _claude.lastError = `exit ${code}: ${stderr.slice(0, 300)}`;
        console.warn('[ClaudeControl] exit ' + code + ' stderr=' + JSON.stringify(stderr.slice(0,500)) + ' stdout=' + JSON.stringify(stdout.slice(0,500)));
        return resolve({ ok: false, error: _claude.lastError, stdout, stderr });
      }
      _claude.hasSession = true; // future calls can use --continue
      _claude.recentOutput = stdout.slice(-4096);
      _claude.lastError = null;
      resolve({ ok: true, output: stdout, stderr });
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      _claude.busy = false;
      _claude.lastError = err.message;
      resolve({ ok: false, error: err.message });
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch {}
      _claude.busy = false;
      _claude.lastError = `timeout > ${timeoutMs}ms`;
      resolve({ ok: false, error: _claude.lastError, stdout, stderr });
    }, timeoutMs);
  });
}

function getLocalClaudeStatus() {
  return {
    available:    _claude.available,
    version:      _claude.version,
    has_session:  _claude.hasSession,
    last_send_at: _claude.lastSendAt,
    sends:        _claude.sends,
    last_error:   _claude.lastError,
    bin_path:     _claude.binPath,
  };
}

// ── Ollama watchdog ───────────────────────────────────────────────────────────
// Throttle: don't attempt restart more than once every 5 minutes.
let _ollamaLastRestartAttempt = 0;
const OLLAMA_RESTART_THROTTLE_MS = 5 * 60 * 1000;

// Required models — if Ollama is up but these are missing, pull them automatically.
const REQUIRED_MODELS = ['minicpm-v'];
let _ollamaLastPullAttempt = 0;
const OLLAMA_PULL_THROTTLE_MS = 30 * 60 * 1000; // don't re-pull more than once per 30min

function pullMissingModels(missingModels) {
  const now = Date.now();
  if (now - _ollamaLastPullAttempt < OLLAMA_PULL_THROTTLE_MS) return;
  _ollamaLastPullAttempt = now;
  for (const model of missingModels) {
    console.log(`[Watchdog] Ollama model '${model}' missing — pulling now...`);
    const ollamaExe = IS_WINDOWS
      ? `"${process.env.LOCALAPPDATA || 'C:\\Users\\' + os.userInfo().username + '\\AppData\\Local'}\\Programs\\Ollama\\ollama.exe"`
      : 'ollama';
    try {
      // OLLAMA_HOST = the server that answered the probe, so the model lands
      // in THAT server's store (the CLI otherwise asks 127.0.0.1).
      spawn(IS_WINDOWS ? 'cmd' : 'sh',
        IS_WINDOWS ? ['/c', `${ollamaExe} pull ${model}`] : ['-c', `ollama pull ${model}`],
        { windowsHide: true, detached: true, stdio: 'ignore', env: { ...process.env, OLLAMA_HOST: ollamaPlan().base } }
      ).unref();
      console.log(`[Watchdog] Pull started for ${model}`);
    } catch (err) {
      console.error(`[Watchdog] Failed to pull ${model}:`, err.message);
    }
  }
}

// Restart history — every attempt is recorded and shipped in the next
// heartbeat so the hub user can SEE in the dashboard what's been tried,
// what worked, what failed, and what error each attempt produced.
// Cleared after a successful Ollama probe so the list shows the current
// down episode only.
const _restartHistory = [];
function _logRestart(entry) {
  _restartHistory.push({ ts: Date.now(), ...entry });
  // Keep last 20 — enough for diagnosis, bounded to keep heartbeat small
  if (_restartHistory.length > 20) _restartHistory.shift();
  console.log('[Watchdog] restart attempt:', JSON.stringify(entry));
}
function getRestartHistory() { return _restartHistory.slice(); }
function clearRestartHistory() { _restartHistory.length = 0; }

// Run a command synchronously enough to CAPTURE its output so we know what
// actually happened. Previously every restart path used spawn+detach+stdio:
// 'ignore' — even when ollama serve immediately errored ('port in use',
// 'model store corrupt', 'access denied'), the error vanished into the void
// and the watchdog kept retrying forever with no signal back to the user.
// Now: a short-lived probe captures stdout/stderr/exitCode and ships them
// back in the heartbeat. The actual long-lived process (when we DO want to
// detach) is started separately AFTER we know the binary at least exists.
function probeCommand(cmd, args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', settled = false;
    try {
      const p = spawn(cmd, args, { windowsHide: true });
      p.stdout?.on('data', d => stdout += d.toString());
      p.stderr?.on('data', d => stderr += d.toString());
      p.on('close', (code) => {
        if (!settled) { settled = true; resolve({ ok: code === 0, exitCode: code, stdout: stdout.slice(0, 500), stderr: stderr.slice(0, 500) }); }
      });
      p.on('error', (err) => {
        if (!settled) { settled = true; resolve({ ok: false, exitCode: null, stdout, stderr: err.message }); }
      });
      setTimeout(() => {
        if (!settled) { try { p.kill(); } catch {} settled = true; resolve({ ok: false, exitCode: null, stdout, stderr: stderr || 'timeout' }); }
      }, timeoutMs);
    } catch (err) {
      if (!settled) { settled = true; resolve({ ok: false, exitCode: null, stdout: '', stderr: err.message }); }
    }
  });
}

// Where Ollama actually installs itself, for when PATH does not have it.
//
// Ollama's Windows installer puts the binary in the USER's profile
// (%LOCALAPPDATA%\\Programs\\Ollama). pan-client runs as a service, and a
// service PATH does not include a user profile - so `where ollama` fails even
// though the binary is right there and works. That single mismatch produced
// 2,479 'hub watchdog: probe_binary failed' alerts, left ollama dead on
// the hub, stalled the embedding backlog at 74,065 rows, and pointed
// OLLAMA_FALLBACK at a corpse. Look in the real places before giving up.
const OLLAMA_CANDIDATES = IS_WINDOWS ? [
  process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Programs\\Ollama\\ollama.exe`,
  'C:\\Program Files\\Ollama\\ollama.exe',
  process.env.ProgramData && `${process.env.ProgramData}\\Ollama\\ollama.exe`,
].filter(Boolean) : [
  '/usr/local/bin/ollama', '/usr/bin/ollama', '/opt/ollama/bin/ollama',
];

function findOllamaBinary() {
  for (const p of OLLAMA_CANDIDATES) { try { if (fsExistsSync(p)) return p; } catch {} }
  return null;
}

async function restartOllama() {
  // Step 0: never start a second server next to one systemd runs. systemd
  // restarts its own; a serve started here as the login user binds
  // 127.0.0.1 with a separate model store (the stray server of Nov 21).
  const plan = ollamaPlan();
  if (plan.systemd) {
    _logRestart({ step: 'systemd', ok: false, skipped: true, error: `not restarting: ${plan.reason}`, base: plan.base });
    return;
  }

  // Step 1: find the binary. PATH first, then the known install locations,
  // because a service PATH routinely cannot see a per-user install.
  const probe = await probeCommand(IS_WINDOWS ? 'where' : 'which', ['ollama'], 3000);
  let ollamaBin = probe.ok ? (probe.stdout.trim().split(/\r?\n/)[0] || 'ollama') : null;
  if (!ollamaBin) {
    ollamaBin = findOllamaBinary();
    if (!ollamaBin) {
      _logRestart({ step: 'probe_binary', ok: false, error: 'ollama not on PATH and not at any known install path', stdout: probe.stdout, stderr: probe.stderr, looked_in: OLLAMA_CANDIDATES });
      return;
    }
    _logRestart({ step: 'probe_binary', ok: true, path: ollamaBin, note: 'not on PATH — resolved from known install location' });
  } else {
    _logRestart({ step: 'probe_binary', ok: true, path: ollamaBin });
  }

  // Step 2: Is port 11434 already bound by a zombie? If yes, spawning a new
  // 'ollama serve' will error 'bind: address already in use' silently.
  // Diagnose this so the user can decide to kill the zombie manually.
  if (IS_WINDOWS) {
    const portProbe = await probeCommand('powershell', ['-NoProfile', '-Command',
      `Get-NetTCPConnection -LocalPort 11434 -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; "$($_.OwningProcess) $($p.ProcessName)" }`
    ], 3000);
    if (portProbe.stdout.trim()) {
      _logRestart({ step: 'port_check', ok: false, error: 'port 11434 already bound', pid_process: portProbe.stdout.trim().slice(0, 150) });
      // Don't try to restart — there's something there. User must kill the zombie.
      return;
    }
  }

  // Poll until Ollama actually answers, or give up. Launching a process is not
  // the same as the service being up, and conflating the two is what turned this
  // watchdog into a no-op that reported success 198 times in a row.
  const _ollamaUp = async (timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${plan.base}/api/tags`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  };

  // Step 3: Launch ollama serve. Use detached + unref so it outlives this
  // pan-client, but route stderr to a log file so we capture failures.
  // Previously stdio:'ignore' threw away the most important diagnostic
  // signal in the entire system. Now we always have an Ollama log.
  if (IS_WINDOWS) {
    // Try the desktop shortcut first (launches the tray app + server).
    // Only if it actually exists: `cmd /c start "" <missing path>` makes `start`
    // raise a "cannot find the file" dialog, and windowsHide:true hides that
    // dialog rather than suppressing it, so the shell blocks forever waiting for
    // a click nobody can make. Unguarded this leaked one stuck cmd.exe per
    // watchdog tick (458 of them, 8GB, before it was caught).
    const shortcut = 'C:\\Users\\Public\\Desktop\\Ollama.lnk';
    if (!existsSync(shortcut)) {
      _logRestart({ step: 'launch_shortcut', ok: false, skipped: true, error: 'shortcut not present — skipping to `ollama serve`', path: shortcut });
    } else try {
      spawn('cmd', ['/c', 'start', '', shortcut], {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      }).unref();
      // Verify. `start` returns as soon as it has handed off, so its exit code
      // says nothing about whether Ollama is listening.
      if (await _ollamaUp()) {
        _logRestart({ step: 'launch_shortcut', ok: true, path: 'C:\\Users\\Public\\Desktop\\Ollama.lnk' });
        return;
      }
      _logRestart({
        step: 'launch_shortcut',
        ok: false,
        error: `shortcut launched but nothing answering at ${plan.base} after 15s`,
        path: 'C:\\Users\\Public\\Desktop\\Ollama.lnk',
      });
      // Fall through to `ollama serve` rather than returning a false success.
    } catch (err) {
      _logRestart({ step: 'launch_shortcut', ok: false, error: err.message });
    }
  }
  // Fallback (Windows + Linux/macOS): ollama serve directly, with stderr captured.
  try {
    const logPath = IS_WINDOWS ? 'C:\\Users\\Public\\ollama-watchdog.log' : '/tmp/ollama-watchdog.log';
    // A FILE DESCRIPTOR, not a WriteStream.
    //
    // createWriteStream() returns immediately with fd === null and only opens
    // the file asynchronously, so handing it straight to spawn() threw
    //   The argument 'stdio' is invalid. Received WriteStream { fd: null, ... }
    // every time. The watchdog therefore never restarted ollama and has been
    // filing a warning alert every 5 minutes instead. openSync gives a real
    // descriptor that spawn accepts, and it is inherited by the detached
    // child, so the parent can close its own copy immediately.
    const fd = openSync(logPath, 'a');
    // Outside the inner block: `p` is scoped to it, and reading p.pid below
    // threw, so every launch was logged as failed with "p is not defined".
    let servePid = null;
    try {
      writeSync(fd, `\n=== ${new Date().toISOString()} pan-client restart attempt ===\n`);
      // Absolute path: the whole point of resolving it above is that the bare
      // name is not resolvable from this process's PATH.
      const p = spawn(ollamaBin, ['serve'], { windowsHide: true, detached: true, stdio: ['ignore', fd, fd] });
      p.unref();
      servePid = p.pid;
    } finally {
      try { closeSync(fd); } catch { /* child holds its own copy */ }
    }
    // Same rule: spawning is not starting. A false ok here makes the steward
    // retry forever instead of raising the alert the user can actually act on.
    const up = await _ollamaUp();
    _logRestart({
      step: 'launch_serve',
      ok: up,
      pid: servePid,
      log_path: logPath,
      ...(up ? {} : { error: `ollama serve spawned but nothing answering at ${plan.base} after 15s — see log_path` }),
    });
  } catch (err) {
    _logRestart({ step: 'launch_serve', ok: false, error: err.message });
  }
}

async function sendHeartbeat() {
  let services = await probeServices();

  // Watchdog: if Ollama is down, attempt to start it (throttled to once per 5 min).
  // restartOllama() now records every step (binary probe, port check, launch
  // attempt) into _restartHistory which the heartbeat ships so the hub user
  // can see WHY restarts are failing.
  const ollamaSvc = services.find(s => s.name === 'ollama');
  const ollamaDown = ollamaSvc?.status === 'down';
  if (ollamaDown && ollamaPlan().restart) {
    const now = Date.now();
    if (now - _ollamaLastRestartAttempt >= OLLAMA_RESTART_THROTTLE_MS) {
      _ollamaLastRestartAttempt = now;
      console.log('[Watchdog] Ollama down — attempting restart');
      await restartOllama();
      // Wait 8s then re-probe so the heartbeat carries fresh status
      await new Promise(r => setTimeout(r, 8000));
      services = await probeServices();
    }
  } else if (_restartHistory.length > 0) {
    // Ollama recovered — clear history so the next down-episode shows clean.
    clearRestartHistory();
  }

  // Watchdog: if Ollama is up but required models are missing (e.g. wiped by upgrade), pull them
  if (!ollamaDown && ollamaSvc && ollamaPlan().pullModels) {
    const installedModels = ollamaSvc.models || [];
    const missing = REQUIRED_MODELS.filter(m => !installedModels.some(i => i.startsWith(m)));
    if (missing.length > 0) {
      console.warn(`[Watchdog] ⚠️ Ollama up but missing required models: ${missing.join(', ')} — pulling`);
      pullMissingModels(missing);
    }
  }

  const svc = detectServiceState();
  send({
    type: 'heartbeat',
    device_id: DEVICE_ID,
    mem_free_mb: Math.round(freemem() / 1024 / 1024),
    mem_total_mb: Math.round(totalmem() / 1024 / 1024),
    uptime_s: Math.round(process.uptime()),
    timestamp: Date.now(),
    services,
    service_state: svc.service_state,
    service_manager: svc.service_manager,
    // Restart history for active down episodes. Empty when everything's
    // healthy. When Ollama is wedged, this is the user's window into what
    // pan-client has actually tried.
    restart_history: getRestartHistory(),
    // Local Claude Code availability — the hub-side router uses this to
    // decide whether to dispatch send_to_local_claude commands here.
    claude_control: getLocalClaudeStatus(),
    // What this computer has free now, for the hub's machine list (machine-status.js, the compute pool).
    machine: machineStatusCached({ config, idle: getIdleSeconds }),
    // System health: drives, memory and processor errors, crashes, temperatures (health.js).
    health: healthCached(),
  });
  // Stamp local heartbeat clock so the tray can render age accurately. We
  // stamp on SEND (not server-ack) because WS doesn't ack at the message
  // layer — if the socket is open and send() didn't throw, the bytes are
  // in flight. ws.on('close') will flip `connected` back to false anyway.
  if (ws?.readyState === WebSocket.OPEN) _lastHeartbeatOkMs = Date.now();
}

// Returns the title of the currently focused window, or null.
async function getActiveWindow() {
  try {
    if (IS_WINDOWS) {
      const script = `
        Add-Type @"
          using System;
          using System.Runtime.InteropServices;
          public class Win32 {
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll", CharSet = CharSet.Unicode)]
            public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
          }
"@
        $h = [Win32]::GetForegroundWindow()
        $s = New-Object System.Text.StringBuilder 256
        [Win32]::GetWindowText($h, $s, 256) | Out-Null
        $s.ToString()
      `.trim();
      // execFileSync with an ARGUMENT ARRAY, not execSync with a string.
      // Two bugs this fixes, both of which were live:
      //  1. execSync(string) runs the command through cmd.exe, so every poll
      //     spawned `cmd.exe /d /s /c "powershell ..."` plus its conhost. That
      //     is a visible console window flashing on the desktop, and
      //     windowsHide:true does NOT suppress the intermediate cmd.exe.
      //     No shell here means no cmd.exe at all.
      //  2. The old code did .replace(/\n/g, ' '), collapsing the script onto a
      //     single line — but `Add-Type @"..."@` is a PowerShell here-string and
      //     `@"` MUST end its line. So this threw
      //     "No characters are allowed after a here-string header" on EVERY call
      //     and active-window detection never once worked. Passing the script as
      //     one argv entry preserves the newlines.
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 3000, windowsHide: true }
      ).toString().trim();
      return out || null;
    } else if (PLATFORM === 'linux') {
      const out = execSync('xdotool getactivewindow getwindowname 2>/dev/null || wmctrl -a :ACTIVE: -v 2>&1 | head -1',
        { timeout: 2000 }).toString().trim();
      return out || null;
    } else if (PLATFORM === 'darwin') {
      const out = execSync(`osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`,
        { timeout: 2000 }).toString().trim();
      return out || null;
    }
  } catch {}
  return null;
}

// Infer a short activity label from window title
function inferActivity(title) {
  if (!title) return 'idle';
  const t = title.toLowerCase();
  if (t.includes('visual studio') || t.includes('vs code') || t.includes('cursor') || t.includes('.js') || t.includes('.py') || t.includes('.ts')) return 'coding';
  if (t.includes('chrome') || t.includes('firefox') || t.includes('edge') || t.includes('brave')) return 'browsing';
  if (t.includes('slack') || t.includes('discord') || t.includes('teams') || t.includes('zoom')) return 'communicating';
  if (t.includes('terminal') || t.includes('cmd') || t.includes('powershell') || t.includes('bash')) return 'terminal';
  if (t.includes('youtube') || t.includes('netflix') || t.includes('vlc') || t.includes('mpv')) return 'watching';
  if (t.includes('figma') || t.includes('photoshop') || t.includes('illustrator')) return 'designing';
  if (t.includes('word') || t.includes('docs') || t.includes('notion') || t.includes('obsidian')) return 'writing';
  if (t.includes('excel') || t.includes('sheets') || t.includes('numbers')) return 'spreadsheets';
  return 'active';
}

// Seconds since the last keyboard or mouse input on this computer, or null when unknown. The hub
// only counts a computer as where he is when it was touched in the last two minutes
// (service/src/intuition/where.js, Nov 26): a window title alone said "coding" all night.
function getIdleSeconds() {
  try {
    if (PLATFORM === 'win32') {
      const script = `
        Add-Type @"
          using System;
          using System.Runtime.InteropServices;
          public class PanIdle {
            [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }
            [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII p);
            public static uint Ms() { LII l = new LII(); l.cbSize = (uint)Marshal.SizeOf(l); GetLastInputInfo(ref l); return (uint)Environment.TickCount - l.dwTime; }
          }
"@
        [PanIdle]::Ms()
      `.trim();
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 3000, windowsHide: true }).toString().trim();
      const ms = Number(out);
      return Number.isFinite(ms) ? Math.round(ms / 1000) : null;
    } else if (PLATFORM === 'linux') {
      const out = execSync('xprintidle 2>/dev/null', { timeout: 2000 }).toString().trim();
      const ms = Number(out);
      return out && Number.isFinite(ms) ? Math.round(ms / 1000) : null;
    } else if (PLATFORM === 'darwin') {
      const out = execSync(`ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}'`, { timeout: 2000 }).toString().trim();
      const s = Number(out);
      return out && Number.isFinite(s) ? s : null;
    }
  } catch {}
  return null;
}

async function sendPresence() {
  try {
    // The window title goes to the hub only while share_window_title is not false in the config
    // (the review of Nov 26: it was sent every 30 s with no way to turn it off). The idle time
    // always goes: it says when the computer was last touched, not what is on it.
    const shareTitle = config.share_window_title !== false;
    const screenTitle = shareTitle ? await getActiveWindow() : null;
    const activity = shareTitle ? inferActivity(screenTitle) : 'active';
    const userId = config.owner || NAME;
    await httpRequest('POST', '/api/v1/client/presence', {
      device_id: DEVICE_ID,
      user_id: userId,
      activity,
      screen_title: screenTitle,
      confidence: screenTitle ? 70 : 20,  // lower confidence if we only have heartbeat-level data
      platform: PLATFORM,
      idle_s: getIdleSeconds(),
    });
  } catch {}  // non-critical — don't crash heartbeat loop
}

// ── Command handlers ──────────────────────────────────────────────────────────
async function handleCommand(msg) {
  const { id, type, ...params } = msg;

  function reply(result, error = null) {
    if (ws?.readyState === WebSocket.OPEN) {
      // WebSocket mode — send result back via WS
      send({ type: 'command_result', id, command_type: type, ok: !error, result, error });
    } else if (id) {
      // HTTP mode — POST result back to hub
      httpRequest('POST', '/api/v1/client/result',
        { device_id: DEVICE_ID, token: TOKEN, id, ok: !error, result, error }).catch(() => {});
    }
  }

  console.log(`[PAN Client] CMD ${type}${id ? ` (${id})` : ''}`);

  try {
    switch (type) {
      case 'ping':
        reply({ pong: true, ts: Date.now() });
        break;

      case 'shell_exec':
        await cmdShellExec(params, reply, id);
        break;

      case 'notification':
        await cmdNotification(params);
        reply({ shown: true });
        break;

      case 'open_app':
        await cmdOpenApp(params);
        reply({ opened: true });
        break;

      case 'open_url':
        await cmdOpenUrl(params);
        reply({ opened: true });
        break;

      case 'tts_speak':
        await cmdTtsSpeak(params);
        reply({ spoken: true });
        break;

      case 'screenshot':
        await cmdScreenshot(params, reply);
        break;

      case 'audio_capture':
        await cmdAudioCapture(params, reply);
        break;

      case 'media_control':
        await cmdMediaControl(params);
        reply({ ok: true });
        break;

      case 'display_control':
        await cmdDisplayControl(params);
        reply({ ok: true });
        break;

      case 'file_transfer':
        await cmdFileTransfer(params, reply);
        break;

      case 'backup_store':
        await cmdBackupStore(params, reply);
        break;

      case 'result_put':
        await cmdResultPut(params, reply);
        break;

      case 'restart_service': {
        const service = params.service || params.action?.replace('restart_', '');
        if (service === 'ollama') {
          try {
            console.log('[Watchdog] restart_service command received — restarting Ollama immediately');
            restartOllama();
            // Wait 8s then re-probe for accurate status
            await new Promise(r => setTimeout(r, 8000));
            const services = await probeServices();
            const ollamaSvc = services.find(s => s.name === 'ollama');
            reply({ ok: true, service: 'ollama', action: 'restart_attempted', status: ollamaSvc?.status || 'unknown' });
          } catch (err) {
            reply(null, `Failed to restart ollama: ${err.message}`);
          }
        } else {
          reply(null, `Unknown service: ${service}`);
        }
        break;
      }

      case 'eval_window':
      case 'wrap_app':
      case 'stream_receive':
      case 'ble_scan':
      case 'smart_home':
        // Phase 6 / stub
        reply(null, `Command type '${type}' requires Tauri shell — not yet implemented`);
        break;

      case 'send_to_local_claude': {
        // Hub-dispatched computer-control command for THIS machine. Runs the
        // user's text against the local Claude Code session (persistent via
        // --continue), captures stdout, returns it so the hub can speak it
        // back as TTS or surface it in the dashboard.
        try {
          const text = params.text || params.command || '';
          // Honor hub-supplied claude_timeout_ms when present; otherwise
          // let sendToLocalClaude use its 180s default — first call after
          // a fresh session cold-starts and routinely runs 30-90s.
          const timeout_ms = params.claude_timeout_ms || 180_000;
          if (!_claude.available) {
            reply(null, 'claude-control not available on this host');
            break;
          }
          const r = await sendToLocalClaude(text, timeout_ms);
          if (!r.ok) {
            reply(null, r.error || 'send_to_local_claude failed');
            break;
          }
          reply({
            ok: true,
            output: (r.output || '').slice(0, 8000),
            sends:  _claude.sends,
            host:   DEVICE_ID,
          });
        } catch (err) {
          reply(null, `send_to_local_claude error: ${err.message}`);
        }
        break;
      }

      case 'self_update': {
        // Auto-update path. Pulls latest pan-client.js from git and respawns
        // ourselves. No manual SSH/RDP needed for the user — the hub sends
        // this command and the remote machine updates itself.
        //
        // Strategy depends on how this pan-client was installed:
        //  - git clone: just `git pull` in the pan-client directory and respawn
        //  - copied file: ask the hub to ship the new pan-client.js (params.bundle
        //    is a base64-encoded string) and write it locally
        //
        // After the new code is on disk we re-exec ourselves so the running
        // process is the updated one. process.argv is preserved so config,
        // tokens, names all carry over.
        const strategy = params.strategy || 'git_pull';
        try {
          if (strategy === 'git_pull') {
            const repoRoot = join(__dirname, '..');
            const probe = await new Promise((resolve) => {
              execFile('git', ['rev-parse', '--git-dir'], { cwd: repoRoot, windowsHide: true }, (err, out) => {
                resolve(err ? null : out.toString().trim());
              });
            });
            if (!probe) {
              reply(null, 'self_update strategy=git_pull but ' + repoRoot + ' is not a git repo');
              break;
            }
            const result = await new Promise((resolve) => {
              execFile('git', ['pull', '--ff-only'], { cwd: repoRoot, windowsHide: true, timeout: 60_000 }, (err, stdout, stderr) => {
                resolve({ ok: !err, stdout: (stdout || '').toString().slice(0, 1000), stderr: (stderr || '').toString().slice(0, 1000) });
              });
            });
            if (!result.ok) {
              reply(null, `git pull failed: ${result.stderr || 'unknown'}`);
              break;
            }
            reply({ ok: true, strategy: 'git_pull', stdout: result.stdout, stderr: result.stderr, respawning_in_ms: 1500 });
            // Respawn with the same args. The OS-level service manager (pm2 /
            // systemd / Task Scheduler / nssm) will re-launch us with the new
            // code. If no service manager is in front of us, exit cleanly so a
            // wrapper loop (or the user) restarts.
            setTimeout(() => {
              console.log('[Self-Update] git pull complete — exiting for respawn');
              process.exit(0);
            }, 1500);
          } else if (strategy === 'bundle' && typeof params.bundle === 'string') {
            // Hub-pushed bundle: write the new pan-client.js to disk, then
            // exit so the supervisor respawns us. Backup the old one first
            // so a bad push is recoverable.
            const targetPath = join(__dirname, 'pan-client.js');
            const backupPath = targetPath + '.prev';
            try { writeFileSync(backupPath, readFileSync(targetPath)); } catch {}
            writeFileSync(targetPath, Buffer.from(params.bundle, 'base64'));
            reply({ ok: true, strategy: 'bundle', written_bytes: params.bundle.length, respawning_in_ms: 1500 });
            setTimeout(() => {
              console.log('[Self-Update] bundle written — exiting for respawn');
              process.exit(0);
            }, 1500);
          } else {
            reply(null, `Unknown self_update strategy: ${strategy}`);
          }
        } catch (err) {
          reply(null, `self_update failed: ${err.message}`);
        }
        break;
      }

      default:
        reply(null, `Unknown command type: ${type}`);
    }
  } catch (err) {
    console.error(`[PAN Client] Error in ${type}:`, err.message);
    send({ type: 'command_result', id, command_type: type, ok: false, error: err.message });
  }
}

// ── shell_exec ───────────────────────────────────────────────────────────────
function cmdShellExec({ command, cwd, timeout_ms = 30_000 }, reply, cmdId) {
  return new Promise((resolve) => {
    const shell = IS_WINDOWS ? 'cmd' : 'bash';
    const shellFlag = IS_WINDOWS ? '/c' : '-c';
    let output = '';
    let errOutput = '';
    const chunks = [];

    const child = exec(command, {
      cwd: cwd || process.cwd(),
      timeout: timeout_ms,
      shell: IS_WINDOWS ? 'cmd.exe' : '/bin/bash',
      windowsHide: true,
    });

    child.stdout.on('data', (chunk) => {
      output += chunk;
      // Stream output chunks back to hub
      send({ type: 'shell_output', id: cmdId, chunk: chunk.toString() });
    });
    child.stderr.on('data', (chunk) => {
      errOutput += chunk;
      send({ type: 'shell_output', id: cmdId, chunk: chunk.toString(), stream: 'stderr' });
    });
    child.on('close', (code) => {
      reply({ exit_code: code, stdout: output, stderr: errOutput });
      resolve();
    });
    child.on('error', (err) => {
      reply(null, err.message);
      resolve();
    });
  });
}

// ── notification ─────────────────────────────────────────────────────────────
function cmdNotification({ title = 'PAN', message, urgency = 'normal' }) {
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      // PowerShell toast notification
      const ps = `
Add-Type -AssemblyName System.Windows.Forms
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = [System.Drawing.SystemIcons]::Information
$notify.Visible = $true
$notify.ShowBalloonTip(5000, '${title.replace(/'/g, "''")}', '${message.replace(/'/g, "''")}', [System.Windows.Forms.ToolTipIcon]::None)
Start-Sleep -Milliseconds 5500
$notify.Dispose()
`;
      execFile('powershell', ['-NoProfile', '-Command', ps],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'linux') {
      execFile('notify-send', [title, message, '-u', urgency],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'darwin') {
      execFile('osascript', ['-e', `display notification "${message}" with title "${title}"`],
        { windowsHide: true }, () => resolve());
    } else {
      resolve();
    }
  });
}

// ── open_app ─────────────────────────────────────────────────────────────────
function cmdOpenApp({ app }) {
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      execFile('powershell', ['-NoProfile', '-Command', `Start-Process '${app}'`],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'darwin') {
      execFile('open', ['-a', app], () => resolve());
    } else {
      execFile(app, [], { detached: true }, () => resolve());
    }
  });
}

// ── open_url ─────────────────────────────────────────────────────────────────
function cmdOpenUrl({ url }) {
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      execFile('powershell', ['-NoProfile', '-Command', `Start-Process '${url}'`],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'darwin') {
      execFile('open', [url], () => resolve());
    } else {
      execFile('xdg-open', [url], () => resolve());
    }
  });
}

// ── tts_speak ────────────────────────────────────────────────────────────────
function cmdTtsSpeak({ text, rate = 1.0, voice }) {
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      const voiceParam = voice ? `$s.Voice = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -match '${voice}' } | Select-Object -First 1 -ExpandProperty VoiceInfo; ` : '';
      const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
${voiceParam}$s.Rate = ${Math.round((rate - 1) * 10)}
$s.Speak('${text.replace(/'/g, "''")}')
`;
      execFile('powershell', ['-NoProfile', '-Command', ps],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'darwin') {
      const args = voice ? ['-v', voice, text] : [text];
      execFile('say', args, () => resolve());
    } else {
      execFile('espeak', [text], () => resolve());
    }
  });
}

// ── screenshot ───────────────────────────────────────────────────────────────
function cmdScreenshot({ format = 'jpeg', quality = 80 }, reply) {
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      const ps = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($screen.Width, $screen.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
[Convert]::ToBase64String($ms.ToArray())
`;
      execFile('powershell', ['-NoProfile', '-Command', ps],
        { windowsHide: true, maxBuffer: 20 * 1024 * 1024 },
        (err, stdout) => {
          if (err) { reply(null, err.message); resolve(); return; }
          reply({ data: stdout.trim(), mime: 'image/jpeg', encoding: 'base64' });
          resolve();
        });
    } else if (PLATFORM === 'darwin') {
      const tmpFile = `/tmp/pan-screenshot-${Date.now()}.jpg`;
      execFile('screencapture', ['-x', '-t', 'jpg', tmpFile], (err) => {
        if (err) { reply(null, err.message); resolve(); return; }
        try {
          const data = readFileSync(tmpFile).toString('base64');
          reply({ data, mime: 'image/jpeg', encoding: 'base64' });
        } catch (e) { reply(null, e.message); }
        resolve();
      });
    } else {
      // Linux: try scrot or import (ImageMagick)
      const tmpFile = `/tmp/pan-screenshot-${Date.now()}.png`;
      execFile('scrot', [tmpFile], (err) => {
        if (err) { reply(null, 'scrot not available: ' + err.message); resolve(); return; }
        try {
          const data = readFileSync(tmpFile).toString('base64');
          reply({ data, mime: 'image/png', encoding: 'base64' });
        } catch (e) { reply(null, e.message); }
        resolve();
      });
    }
  });
}

// ── media_control ────────────────────────────────────────────────────────────
function cmdMediaControl({ action }) {
  // action: play, pause, next, prev, volume_up, volume_down, mute
  return new Promise((resolve) => {
    if (IS_WINDOWS) {
      const keyMap = {
        play: '0xB3', pause: '0xB3', next: '0xB0', prev: '0xB1',
        volume_up: '0xAF', volume_down: '0xAE', mute: '0xAD',
      };
      const key = keyMap[action];
      if (!key) { resolve(); return; }
      const ps = `
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class PAN {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
}
"@
[PAN]::keybd_event(${key}, 0, 1, 0)
[PAN]::keybd_event(${key}, 0, 3, 0)
`;
      execFile('powershell', ['-NoProfile', '-Command', ps],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'linux') {
      const keyMap = {
        play: 'XF86AudioPlay', pause: 'XF86AudioPause', next: 'XF86AudioNext',
        prev: 'XF86AudioPrev', volume_up: 'XF86AudioRaiseVolume',
        volume_down: 'XF86AudioLowerVolume', mute: 'XF86AudioMute',
      };
      const key = keyMap[action];
      if (key) execFile('xdotool', ['key', key], () => resolve());
      else resolve();
    } else {
      resolve();
    }
  });
}

// ── display_control ──────────────────────────────────────────────────────────
function cmdDisplayControl({ action }) {
  // action: sleep, wake, brightness_up, brightness_down
  return new Promise((resolve) => {
    if (IS_WINDOWS && action === 'sleep') {
      execFile('powershell', ['-NoProfile', '-Command',
        `(Add-Type -MemberDefinition '[DllImport("user32.dll")]public static extern int SendMessage(int hWnd,int hMsg,int wParam,int lParam);' -Name T -PassThru)::SendMessage(-1,0x0112,0xF170,2)`],
        { windowsHide: true }, () => resolve());
    } else if (PLATFORM === 'darwin' && action === 'sleep') {
      execFile('pmset', ['displaysleepnow'], () => resolve());
    } else {
      resolve();
    }
  });
}

// ── audio_capture ─────────────────────────────────────────────────────────────
// Push-to-talk mic capture. Records `duration_ms` of audio via ffmpeg using the
// OS-native default input device, returns base64-encoded 16-bit PCM WAV.
//
// Requires ffmpeg on PATH. PAN clients that ship with the whisper STT pipeline
// already have it; clients that don't will get a clear "ffmpeg not found" error.
function cmdAudioCapture({ duration_ms = 5000, sample_rate = 16000 }, reply) {
  return new Promise((resolve) => {
    const tmpDir = process.env.TEMP || process.env.TMPDIR || '/tmp';
    const tmpFile = join(tmpDir, `pan-capture-${Date.now()}-${process.pid}.wav`);
    const seconds = (Math.max(500, Math.min(30000, Number(duration_ms) || 5000)) / 1000).toFixed(3);

    // Per-platform ffmpeg input selection.
    //   Windows: dshow with "default" (most installs route this to the active mic)
    //   macOS:   avfoundation with ":0" (default audio input)
    //   Linux:   pulse "default"  (falls back to alsa "default" if pulse missing)
    let inputArgs;
    if (IS_WINDOWS) {
      inputArgs = ['-f', 'dshow', '-i', 'audio=default'];
    } else if (PLATFORM === 'darwin') {
      inputArgs = ['-f', 'avfoundation', '-i', ':0'];
    } else {
      inputArgs = ['-f', 'pulse', '-i', 'default'];
    }

    const ffArgs = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      ...inputArgs,
      '-t', seconds,
      '-ac', '1',
      '-ar', String(sample_rate),
      '-acodec', 'pcm_s16le',
      tmpFile,
    ];

    let child;
    try {
      child = spawn('ffmpeg', ffArgs, { windowsHide: true });
    } catch (e) {
      reply(null, `ffmpeg spawn failed: ${e.message}`);
      return resolve();
    }

    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });

    child.on('error', (err) => {
      reply(null, `ffmpeg error: ${err.message} (ffmpeg installed?)`);
      resolve();
    });

    // Hard stop: ffmpeg may run slightly long. Kill after duration + 3s safety.
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, Number(duration_ms) + 3000);

    child.on('close', (code) => {
      clearTimeout(killTimer);
      try {
        if (!existsSync(tmpFile)) {
          reply(null, `ffmpeg produced no output (code ${code}) ${stderr.slice(-300)}`);
          return resolve();
        }
        const buf = readFileSync(tmpFile);
        try { unlinkSync(tmpFile); } catch {}
        const audio_b64 = buf.toString('base64');
        reply({
          audio_b64,
          format: 'wav',
          sample_rate,
          seconds: Number(seconds),
          bytes: buf.length,
        });
      } catch (e) {
        reply(null, `audio_capture read failed: ${e.message}`);
      }
      resolve();
    });
  });
}

// ── file_transfer ─────────────────────────────────────────────────────────────
function cmdFileTransfer({ direction, url, local_path }, reply) {
  return new Promise((resolve) => {
    if (direction === 'download') {
      // Download from hub URL to local path
      const proto = url.startsWith('https') ? https : http;
      const file = createWriteStream(local_path);
      proto.get(url, (res) => {
        res.pipe(file);
        file.on('finish', () => { file.close(); reply({ saved: local_path }); resolve(); });
      }).on('error', (err) => { reply(null, err.message); resolve(); });
    } else {
      reply(null, 'Upload not yet implemented');
      resolve();
    }
  });
}

// ── result_put ──────────────────────────────────────────────────────────────
// A file going back to the hub (the compute pool, board 1353; hub results-store.js). The hub has made
// a one-time token for this file (its size and SHA-256); this asks how much has arrived and sends the
// next pieces, 4 MB each, so a dropped link goes on from there. Answered when all of it is there and
// checked by the hub, or with why not.
function hubPut(path, buf, offset) {
  return new Promise((resolve, reject) => {
    const mod = HUB_HTTP.startsWith('https') ? https : http;
    const u = new URL(HUB_HTTP + path);
    const req = mod.request({ hostname: u.hostname, port: u.port || (HUB_HTTP.startsWith('https') ? 443 : 80), path: u.pathname, method: 'PUT',
      headers: { 'User-Agent': 'PAN-Client/1.0', 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'X-Offset': String(offset), 'X-Device-Id': DEVICE_ID },
      rejectUnauthorized: false, timeout: 120_000 }, (res) => {
      let data = ''; res.on('data', (d) => (data += d));
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch { resolve({ status: res.statusCode, body: data }); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('hub did not take the piece within 120 s')));
    req.write(buf); req.end();
  });
}
async function cmdResultPut({ local_path, path }, reply) {
  const PIECE = 4 * 1024 * 1024;
  if (!/^\/api\/v1\/results\/put\/[0-9a-f]{64}$/.test(String(path || ''))) return reply(null, 'not a result upload');
  const fsp = await import('fs/promises');
  let fh;
  try {
    const st = await fsp.stat(String(local_path || ''));
    fh = await fsp.open(local_path, 'r');
    let tries = 0;
    for (;;) {
      const s = await httpRequest('GET', path, null, 15_000);
      if (s.status !== 200) return reply(null, `the hub has no such upload (${s.status})`);
      if (s.body.state === 'done') return reply({ ok: true, sent: s.body.received, path: local_path });
      if (s.body.size !== st.size) return reply(null, `size differs: hub expects ${s.body.size}, file is ${st.size}`);
      const at = s.body.received;
      const n = Math.min(PIECE, st.size - at);
      const buf = Buffer.alloc(n);
      await fh.read(buf, 0, n, at);
      const r = await hubPut(path, buf, at).catch((e) => ({ status: 0, body: { error: e.message } }));
      if (r.status === 200) { tries = 0; continue; }
      if (r.status === 422) return reply(null, r.body?.error || 'the file did not match its SHA-256');
      if (++tries > 8) return reply(null, `stopped after 8 failed pieces: ${r.body?.error || r.status}`);
      await new Promise((ok) => setTimeout(ok, Math.min(60_000, 2000 * tries)));
    }
  } catch (e) {
    reply(null, e.message);
  } finally { try { await fh?.close(); } catch {} }
}

// ── backup_store ──────────────────────────────────────────────────────────────
// The hub's nightly copy of its database (hub backup-job.js, board 1305). The command is
// answered at once; the copy is fetched in the background in Range pieces into <name>.part,
// going on from what is already there (also after a restart: the job is kept in pending.json).
// The hub sends a piece only between 01:00 and 07:00 and when he is quiet, at most 1.5 MB/s,
// and says 503 with Retry-After otherwise. When all of it is here: size and sha256 checked,
// named, newest `keep` kept, and the hub told. The copy is encrypted with the hub's key, which
// never comes here.
const BACKUP_DAILY = /^pan-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.db$/;
const BACKUP_DIR = join(os.homedir(), 'PAN-backups');
const BACKUP_PENDING = join(BACKUP_DIR, 'pending.json');
let _backupJob = null;     // the job being fetched
let _backupRunning = false;
function backupsBeyondKeep(names, keep) {
  return names.filter((n) => BACKUP_DAILY.test(n)).sort().reverse().slice(Math.max(0, keep));
}
async function cmdBackupStore(params, reply) {
  const { name, size, sha256, path, report, token, keep = 3 } = params;
  if (!BACKUP_DAILY.test(String(name || '')) || !/^\/api\/v1\/replication\/fetch\/[0-9a-f]{64}$/.test(String(path || ''))
      || !/^[0-9a-f]{64}$/.test(String(sha256 || '')) || !(Number(size) > 0)) {
    return reply(null, 'not a backup this computer takes');
  }
  const fsm = await import('fs');
  mkdirSync(BACKUP_DIR, { recursive: true });
  // A different copy than the one in progress: the older .part goes.
  if (_backupJob && _backupJob.name !== name) { try { unlinkSync(join(BACKUP_DIR, _backupJob.name + '.part')); } catch {} }
  _backupJob = { name, size: Number(size), sha256, path, report: report || '/api/v1/replication/stored', token, keep };
  fsm.writeFileSync(BACKUP_PENDING, JSON.stringify(_backupJob));
  const have = fsm.existsSync(join(BACKUP_DIR, name + '.part')) ? fsm.statSync(join(BACKUP_DIR, name + '.part')).size : 0;
  console.log(`[Backup] will fetch ${name} (${(Number(size) / 1e9).toFixed(2)} GB, ${(have / 1e9).toFixed(2)} GB already here)`);
  reply({ accepted: true, have });
  runBackupFetch();
}
function resumeBackupFetch() {
  try {
    if (!existsSync(BACKUP_PENDING)) return;
    _backupJob = JSON.parse(readFileSync(BACKUP_PENDING, 'utf8'));
    console.log(`[Backup] going on with ${_backupJob.name} after a restart`);
    runBackupFetch();
  } catch {}
}
function backupPiece(job, from) {
  return new Promise((resolve) => {
    const mod = HUB_HTTP.startsWith('https') ? https : http;
    const u = new URL(HUB_HTTP + job.path);
    const req = mod.get({ hostname: u.hostname, port: u.port || (HUB_HTTP.startsWith('https') ? 443 : 80), path: u.pathname,
      headers: { 'User-Agent': 'PAN-Client/1.0', Range: `bytes=${from}-` }, rejectUnauthorized: false, timeout: 60_000 }, async (res) => {
      if (res.statusCode !== 206 && res.statusCode !== 200) {
        res.resume();
        const wait = Math.max(60, Math.min(3600, Number(res.headers['retry-after']) || 300));
        return resolve({ status: res.statusCode, wait });
      }
      const fsm = await import('fs');
      const out = fsm.createWriteStream(join(BACKUP_DIR, job.name + '.part'), { flags: 'a' });
      let done = false;
      const finish = (r) => { if (done) return; done = true; out.end(() => resolve(r)); };
      res.on('data', (d) => out.write(d));
      res.on('end', () => finish({ status: res.statusCode }));
      res.on('aborted', () => finish({ status: 'cut', wait: 60 }));
      res.on('error', () => finish({ status: 'cut', wait: 60 }));
      res.on('close', () => finish({ status: 'cut', wait: 60 }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 'error', wait: 120 }));
  });
}
async function runBackupFetch() {
  if (_backupRunning || !_backupJob) return;
  _backupRunning = true;
  const fsm = await import('fs');
  const { createHash } = await import('crypto');
  const tell = (body) => httpRequest('POST', _backupJob.report, { token: _backupJob.token, name: _backupJob.name, ...body }).catch(() => {});
  try {
    while (_backupJob) {
      const job = _backupJob;
      const part = join(BACKUP_DIR, job.name + '.part');
      const have = fsm.existsSync(part) ? fsm.statSync(part).size : 0;
      if (have > job.size) { unlinkSync(part); continue; }
      if (have === job.size) {
        const h = createHash('sha256');
        await new Promise((res, rej) => fsm.createReadStream(part, { highWaterMark: 4 << 20 }).on('data', (d) => h.update(d)).on('end', res).on('error', rej));
        const sha = h.digest('hex');
        if (sha !== job.sha256) {
          unlinkSync(part);
          console.log(`[Backup] ${job.name}: checksum does not match, fetching again`);
          await tell({ ok: false, error: 'checksum did not match on arrival; fetching again' });
          continue;
        }
        const final = join(BACKUP_DIR, job.name);
        fsm.renameSync(part, final);
        const removed = [];
        for (const old of backupsBeyondKeep(fsm.readdirSync(BACKUP_DIR), job.keep)) { try { unlinkSync(join(BACKUP_DIR, old)); removed.push(old); } catch {} }
        console.log(`[Backup] ${job.name} stored and checked${removed.length ? `, removed ${removed.join(', ')}` : ''}`);
        await tell({ ok: true, path: final, size: job.size, sha256: sha });
        if (_backupJob === job) { _backupJob = null; try { unlinkSync(BACKUP_PENDING); } catch {} }
        break;
      }
      const r = await backupPiece(job, have);
      if (r.status === 404 || r.status === 416) {
        // the hub no longer offers this copy: keep the .part, wait for the hub to send the job again
        console.log(`[Backup] ${job.name}: the hub stopped offering it (${r.status}); waiting for it to ask again`);
        if (_backupJob === job) _backupJob = null;
        break;
      }
      if (r.wait) await new Promise((res) => setTimeout(res, r.wait * 1000));
    }
  } catch (e) {
    console.log(`[Backup] stopped: ${e.message}`);
  } finally {
    _backupRunning = false;
  }
}

// ── Boot ─────────────────────────────────────────────────────────────────────
console.log(`[PAN Client] v${VERSION} — ${NAME} (${PLATFORM}/${arch()})`);
console.log(`[PAN Client] Hub: ${HUB_WS}`);
console.log(`[PAN Client] Hub HTTP: ${HUB_HTTP}`);

// Probe Claude Code at startup so the first heartbeat already reports
// availability accurately. Non-blocking — if claude isn't installed, the
// flag stays false and the hub-side router won't dispatch send_to_local_claude
// commands to this device.
_initLocalClaude().catch(e => console.warn('[ClaudeControl] init failed:', e.message));

async function boot() {
  // Step 1: HTTP register — works through Cloudflare (no WebSocket upgrade needed)
  console.log('[PAN Client] Registering with hub via HTTP...');
  let registered = false;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await httpRegister();
      if (res.status === 200 && res.body?.ok) {
        console.log(`[PAN Client] Registered ✓ status=${res.body.status}`);
        registered = true;
        break;
      } else if (res.status === 403) {
        console.error('[PAN Client] Device was denied by hub owner. Exiting.');
        process.exit(1);
      } else if (res.status === 401) {
        console.error('[PAN Client] Invalid or expired token. Exiting.');
        process.exit(1);
      } else {
        console.error(`[PAN Client] Registration failed (attempt ${attempt}): HTTP ${res.status} ${JSON.stringify(res.body)}`);
      }
    } catch (err) {
      console.error(`[PAN Client] Registration error (attempt ${attempt}): ${err.message}`);
    }
    if (attempt < 5) await new Promise(r => setTimeout(r, 3000));
  }

  if (!registered) {
    console.error('[PAN Client] Could not reach hub after 5 attempts. Check the hub URL and your internet connection.');
    process.exit(1);
  }

  // Step 2: Poll for approval (hub owner sees the request in their dashboard)
  console.log('[PAN Client] Waiting for hub owner to approve this device...');
  let approved = false;
  const POLL_INTERVAL = 5000;
  const MAX_WAIT = 10 * 60 * 1000; // 10 minutes
  const started = Date.now();
  let lastLog = 0;
  while (Date.now() - started < MAX_WAIT) {
    try {
      const status = await httpPollStatus();
      if (status.status === 'approved') {
        console.log('[PAN Client] Approved by hub owner! ✓ Connecting...');
        approved = true;
        _approved = true;
        break;
      } else if (status.status === 'denied') {
        console.error('[PAN Client] Connection denied by hub owner.');
        _approved = false;
        process.exit(1);
      } else {
        _approved = false; // pending = not-yet-approved for tray display
      }
      // Still pending — log every 30s so the window doesn't look frozen
      const elapsed = Math.round((Date.now() - started) / 1000);
      if (Date.now() - lastLog > 30000) {
        console.log(`[PAN Client] Pending approval... (${elapsed}s elapsed)`);
        lastLog = Date.now();
      }
    } catch (err) {
      // Network hiccup — keep polling
    }
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }

  if (!approved) {
    console.error('[PAN Client] Timed out waiting for approval (10 min). Exiting.');
    process.exit(1);
  }

  // A backup of the hub's database that was still arriving when this client stopped goes on.
  resumeBackupFetch();

  // Step 3: Try WebSocket (works on same network / Tailscale)
  // If it fails, fall back to HTTP polling — the only thing that works through Cloudflare.
  let wsWorking = false;
  ws = new WebSocket(getWsUrl(), { handshakeTimeout: 8000, rejectUnauthorized: false });
  await new Promise(resolve => {
    ws.once('open', () => { wsWorking = true; resolve(); });
    ws.once('error', () => resolve()); // error fires before close
    ws.once('close', resolve);
    setTimeout(resolve, 9000); // don't wait forever
  });

  if (wsWorking) {
    console.log('[PAN Client] WebSocket connected ✓ — using real-time mode');
    // Send register immediately for the initial connection (ws.once('open') already fired,
    // so the ws.on('open') handler below won't run until the next reconnect).
    connected = true;
    {
      const svc = detectServiceState();
      send({ type: 'register', device_id: DEVICE_ID, name: NAME, version: VERSION,
             platform: PLATFORM, arch: arch(), capabilities, hostname: hostname(), token: TOKEN,
             service_state: svc.service_state, service_manager: svc.service_manager });
    }
    heartbeatTimer = setInterval(sendHeartbeat, 30_000);
    pingTimer = setInterval(() => { if (ws?.readyState === WebSocket.OPEN) ws.ping(); }, 15_000);
    setInterval(sendPresence, 30_000);
    sendPresence();
    // T2: live capability poll — refresh devices.capabilities JSON every 5min via /register upsert
    setInterval(refreshCapabilitiesAndReregister, CAP_REFRESH_MS);
    refreshCapabilitiesAndReregister(); // initial probe

    // Normal WS path — reconnect on drop (also re-registers on every reconnect)
    ws.on('open', () => {
      connected = true;
      reconnectDelay = 2000;
      const svc = detectServiceState();
      send({ type: 'register', device_id: DEVICE_ID, name: NAME, version: VERSION,
             platform: PLATFORM, arch: arch(), capabilities, hostname: hostname(), token: TOKEN,
             service_state: svc.service_state, service_manager: svc.service_manager });
      heartbeatTimer = setInterval(sendHeartbeat, 30_000);
      pingTimer = setInterval(() => { if (ws?.readyState === WebSocket.OPEN) ws.ping(); }, 15_000);
      setInterval(sendPresence, 30_000);
      sendPresence(); // initial presence on connect
      setInterval(refreshCapabilitiesAndReregister, CAP_REFRESH_MS);
      refreshCapabilitiesAndReregister();
    });
    ws.on('message', async (data) => { let msg; try { msg = JSON.parse(data); } catch { return; } await handleCommand(msg); });
    ws.on('close', () => { connected = false; clearInterval(heartbeatTimer); clearInterval(pingTimer); scheduleReconnect(); });
  } else {
    console.log('[PAN Client] WebSocket unavailable (Cloudflare tunnel) — using HTTP polling mode');
    try { ws.terminate(); } catch {}
    ws = null;
    startHttpMode();
  }
}

// ── HTTP polling mode (Cloudflare tunnel) ────────────────────────────────────
function startHttpMode() {
  console.log('[PAN Client] HTTP mode active — polling for commands every 3s, heartbeat every 20s');

  // Heartbeat — keeps device showing as "online" in dashboard
  (async function heartbeatLoop() {
    while (true) {
      try {
        let services = await probeServices();
        // Watchdog: attempt to restart Ollama if down (same throttle as WS mode)
        const ollamaDown = services.some(s => s.name === 'ollama' && s.status === 'down');
        if (ollamaDown && ollamaPlan().restart) {
          const now = Date.now();
          if (now - _ollamaLastRestartAttempt >= OLLAMA_RESTART_THROTTLE_MS) {
            _ollamaLastRestartAttempt = now;
            console.log('[Watchdog] Ollama down — attempting restart');
            restartOllama();
            await new Promise(r => setTimeout(r, 8000));
            services = await probeServices();
          }
        }
        const svc = detectServiceState();
        const hbResp = await httpRequest('POST', '/api/v1/client/heartbeat', {
          device_id: DEVICE_ID,
          mem_free_mb: Math.round(freemem() / 1024 / 1024),
          mem_total_mb: Math.round(totalmem() / 1024 / 1024),
          uptime_s: Math.round(process.uptime()),
          services,
          service_state: svc.service_state,
          service_manager: svc.service_manager,
          restart_history: getRestartHistory(),
          claude_control: getLocalClaudeStatus(),
        });
        // HTTP path proves server reachability — record success for the tray.
        _lastHeartbeatOkMs = Date.now();
        connected = true;
        // The hub piggybacks pending commands on the heartbeat response so
        // HTTP-poll clients (no WS) still receive instructions. Execute any
        // that arrived. self_update is the most important one here — the
        // hub uses it to push pan-client updates to minipc etc without
        // anyone SSHing to those machines.
        try {
          const cmds = Array.isArray(hbResp?.body?.commands) ? hbResp.body.commands : [];
          for (const c of cmds) {
            if (!c?.type) continue;
            console.log(`[HTTP-Poll] Executing pulled command: ${c.type}`);
            await handleCommand({ id: c.id, type: c.type, params: c.params || {} });
          }
        } catch (e) {
          console.warn('[HTTP-Poll] command execution failed:', e.message);
        }
      } catch {
        connected = false;
      }
      await new Promise(r => setTimeout(r, 20_000));
    }
  })();

  // Presence loop — reports active window + activity every 30s
  (async function presenceLoop() {
    await sendPresence(); // initial
    // T2: live capability poll (HTTP mode)
    setInterval(refreshCapabilitiesAndReregister, CAP_REFRESH_MS);
    refreshCapabilitiesAndReregister();
    while (true) {
      await new Promise(r => setTimeout(r, 30_000));
      await sendPresence();
    }
  })();

  // Command poll loop — long-polls server (25s hold), executes command, posts result back
  (async function pollLoop() {
    while (true) {
      try {
        const r = await httpRequest('GET',
          `/api/v1/client/poll?device_id=${encodeURIComponent(DEVICE_ID)}&token=${encodeURIComponent(TOKEN)}`);
        const cmd = r.body?.command; // singular — server returns one command at a time
        if (cmd) {
          console.log(`[PAN Client] HTTP CMD ${cmd.type} (${cmd.id})`);
          handleCommand(cmd).catch(() => {});
        }
        // null = poll timed out with no command — loop immediately (server already waited 25s)
      } catch { await new Promise(r => setTimeout(r, 3_000)); }
    }
  })();
}


boot().catch(err => {
  console.error('[PAN Client] Fatal boot error:', err.message);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[PAN Client] Shutting down...');
  send({ type: 'disconnect', device_id: DEVICE_ID, reason: 'shutdown' });
  setTimeout(() => process.exit(0), 500);
});
process.on('SIGTERM', () => {
  send({ type: 'disconnect', device_id: DEVICE_ID, reason: 'shutdown' });
  setTimeout(() => process.exit(0), 500);
});

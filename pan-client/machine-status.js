// What this computer has free right now, for the hub's machine list (the compute pool; Kali Cluster
// asked Dec 9 2026 for one place that says which machine is available). Sampled once a minute, at
// most, and sent with the heartbeat as `machine`; the hub keeps the newest (GET /api/v1/machines).
// Reads only: nothing here changes the computer. Every read runs as its own process and is waited
// on, so the client never blocks. Tool versions are cached for an hour.
//
// Fields (each sample carries its own `at`): ram_total_gb, ram_free_gb, gpus [{name, vram_total_gb,
// vram_free_gb, util_pct}], cpu_pct, load1, cores, desktop_session, locked, owner_idle_s, on_battery,
// games_running, game_titles, tools {godot, blender, python, ffmpeg: {version, path} or null},
// data [{name, path, present, free_disk_gb}]. Tool paths and data folders can be set in the client's
// config as machine_tools {name: path} and machine_data [{name, path}].
import { execFile } from 'child_process';
import { existsSync, statfsSync } from 'fs';
import os from 'os';

const WIN = process.platform === 'win32';
const run = (cmd, args, ms = 5000) => new Promise((res) => {
  try { execFile(cmd, args, { timeout: ms, windowsHide: true, encoding: 'utf8' }, (err, out) => res(err ? '' : String(out || '').trim())); } catch { res(''); }
});
const gb = (b) => Math.round((b / 1073741824) * 10) / 10;
const firstLine = (t) => String(t || '').split(/\r?\n/)[0] || '';

let lastCpu = null;
setTimeout(() => { try { cpuPct(); } catch {} }, 0);   // a first reading, so the first sample has a figure
function cpuPct() {
  const now = os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.all += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, all: 0 });
  const prev = lastCpu; lastCpu = now;
  if (!prev || now.all === prev.all) return null;
  return Math.round(100 * (1 - (now.idle - prev.idle) / (now.all - prev.all)));
}

/** Pure: graphics cards from `nvidia-smi --query-gpu=name,memory.total,memory.free,utilization.gpu --format=csv,noheader,nounits`. */
export function gpusFrom(csv) {
  return String(csv || '').split(/\r?\n/).map((l) => l.split(',').map((s) => s.trim())).filter((p) => p.length >= 4 && p[0])
    .map(([name, tot, free, util]) => ({ name, vram_total_gb: Math.round(Number(tot) / 102.4) / 10, vram_free_gb: Math.round(Number(free) / 102.4) / 10, util_pct: Number(util) }));
}

const SESSION_PS = `$e = @(Get-Process explorer -ErrorAction SilentlyContinue).Count -gt 0
$l = @(Get-Process LogonUI -ErrorAction SilentlyContinue).Count -gt 0
$g = @(Get-Process | Where-Object { $_.ProcessName -match '^godot' } | ForEach-Object { $_.MainWindowTitle })
$b = $null; try { $s = (Get-CimInstance Win32_Battery -ErrorAction Stop | Select-Object -First 1).BatteryStatus; if ($s) { $b = ($s -eq 1) } } catch {}
@{ desktop = $e; locked = $l; games = $g; on_battery = $b } | ConvertTo-Json -Compress`;

async function session() {
  if (WIN) {
    try {
      const j = JSON.parse((await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', SESSION_PS], 8000)) || '{}');
      return { desktop_session: !!j.desktop, locked: !!j.locked, games: [].concat(j.games || []).filter((t) => t !== null), on_battery: j.on_battery ?? null };
    } catch { return { desktop_session: null, locked: null, games: [], on_battery: null }; }
  }
  const users = await run('loginctl', ['list-sessions', '--no-legend']);
  const games = (await run('pgrep', ['-i', 'godot'])).split('\n').filter(Boolean).map(() => '');
  const st = await run('sh', ['-c', 'cat /sys/class/power_supply/BAT*/status 2>/dev/null | head -1']);
  return { desktop_session: /seat\d/.test(users), locked: null, games, on_battery: st ? /discharging/i.test(st) : null };
}

async function toolVersion(name, path) {
  const exe = path || firstLine(await run(WIN ? 'where' : 'which', [name]));
  if (!exe || (path && !existsSync(path))) return null;
  const out = firstLine(await run(exe, [name === 'ffmpeg' ? '-version' : '--version'], 15000));
  // Windows' Store placeholder (WindowsApps\python.exe) answers nothing: not installed.
  if (!out && /WindowsApps/i.test(exe)) return null;
  return { version: out.slice(0, 80) || null, path: exe };
}
let toolsCache = { at: 0, v: null };
async function tools(cfg = {}) {
  if (toolsCache.v && Date.now() - toolsCache.at < 3600_000) return toolsCache.v;
  const want = cfg.machine_tools || {};
  const v = {};
  for (const name of ['godot', 'blender', 'python', 'ffmpeg']) v[name] = await toolVersion(name === 'python' && !WIN ? 'python3' : name, want[name]);
  toolsCache = { at: Date.now(), v };
  return v;
}

function data(cfg = {}) {
  return (Array.isArray(cfg.machine_data) ? cfg.machine_data : []).slice(0, 10).map((d) => {
    const path = String(d.path || ''); const present = !!path && existsSync(path);
    let free = null; try { if (present) { const s = statfsSync(path); free = gb(s.bavail * s.bsize); } } catch {}
    return { name: String(d.name || '').slice(0, 40), path, present, free_disk_gb: free };
  });
}

/** One sample. idle: seconds since the owner last touched keyboard or mouse (the client's own reader). */
export async function machineStatus({ config = {}, idle = () => null } = {}) {
  const [s, gpuCsv, tl] = await Promise.all([session(), run('nvidia-smi', ['--query-gpu=name,memory.total,memory.free,utilization.gpu', '--format=csv,noheader,nounits']), tools(config)]);
  let idleS = null; try { idleS = idle(); } catch {}
  return {
    at: Date.now(),
    ram_total_gb: gb(os.totalmem()), ram_free_gb: gb(os.freemem()),
    gpus: gpusFrom(gpuCsv),
    cpu_pct: cpuPct(), load1: WIN ? null : Math.round(os.loadavg()[0] * 100) / 100, cores: os.cpus().length,
    desktop_session: s.desktop_session, locked: s.locked, owner_idle_s: idleS, on_battery: s.on_battery,
    games_running: s.games.length, game_titles: s.games.filter(Boolean).slice(0, 5),
    tools: tl, data: data(config),
  };
}

let last = { at: 0, v: null };
let taking = null;
/** The newest sample; a new one is taken in the background when it is a minute old. Never throws. */
export function machineStatusCached(opts) {
  if (!taking && Date.now() - last.at >= 55_000) {
    taking = machineStatus(opts).then((v) => { last = { at: Date.now(), v }; }).catch(() => {}).finally(() => { taking = null; });
  }
  return last.v;
}

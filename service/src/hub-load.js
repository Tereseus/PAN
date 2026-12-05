// How busy the hub is right now, for the app's home screen widget (board 1231, the owner Dec 5 2026,
// in the car: lag and crashes on the car unit, "I need to see what is happening"). The widget shows
// this device's CPU and RAM and the hub's, every 5 s while the screen is on.
//
// CPU: the share of all cores busy since the last reading (os.cpus() deltas; os.loadavg is always 0
// on Windows). RAM: used and total. Top processes by CPU: Windows only, read at most every 15 s in the
// background and never waited for, so a reading costs nothing.

import { cpus, totalmem, freemem, platform } from 'os';
import { execFile } from 'child_process';

/** Pure: summed idle and total CPU time across cores, from os.cpus(). */
export function cpuTimes(list) {
  let idle = 0, total = 0;
  for (const c of list || []) {
    const t = c?.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
  }
  return { idle, total };
}

/** Pure: percent of CPU busy between two readings, 0 to 100, null when nothing passed. */
export function cpuPercent(a, b) {
  if (!a || !b) return null;
  const total = b.total - a.total;
  if (!(total > 0)) return null;
  const busy = total - (b.idle - a.idle);
  return Math.max(0, Math.min(100, Math.round((busy / total) * 100)));
}

let _prev = null;        // { times, at }
let _last = null;        // the last percent, kept when two readings come too close
let _top = { at: 0, list: [] };
let _topWork = null;

const TOP_EVERY_MS = 15_000;

function readTop() {
  if (platform() !== 'win32' || _topWork || Date.now() - _top.at < TOP_EVERY_MS) return;
  // Current CPU per process (the perf counter is already a percent of one core); _Total and Idle out.
  const ps = "Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' } | Sort-Object PercentProcessorTime -Descending | Select-Object -First 3 | ForEach-Object { '{0}|{1}|{2}' -f $_.Name, $_.PercentProcessorTime, [int]($_.WorkingSetPrivate/1MB) }";
  _topWork = new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 10_000 }, (err, out) => {
      const cores = cpus().length || 1;
      if (!err) {
        _top = { at: Date.now(), list: String(out).trim().split(/\r?\n/).map((l) => {
          const [name, pct, mb] = l.split('|');
          return { name: String(name || '').replace(/#\d+$/, ''), cpu: Math.round((+pct || 0) / cores), mb: +mb || 0 };
        }).filter((p) => p.name) };
      } else _top = { at: Date.now(), list: _top.list };
      _topWork = null;
      resolve();
    });
  });
}

/** The hub's load now: { cpu, ram_used_gb, ram_total_gb, cores, top }. Never throws, never waits. */
export function hubLoad(now = Date.now()) {
  const times = cpuTimes(cpus());
  let cpu = null;
  if (_prev && now - _prev.at >= 400) { cpu = cpuPercent(_prev.times, times); _prev = { times, at: now }; }
  else if (!_prev) _prev = { times, at: now };
  if (cpu != null) _last = cpu;
  readTop();
  const gb = (b) => Math.round((b / 2 ** 30) * 10) / 10;
  return {
    cpu: cpu ?? _last,
    ram_used_gb: gb(totalmem() - freemem()),
    ram_total_gb: gb(totalmem()),
    cores: cpus().length,
    top: _top.list,
  };
}
// A first reading at start, so the first call already has a percent once 400 ms have passed.
hubLoad();

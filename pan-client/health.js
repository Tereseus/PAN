// System health of this computer (the owner, Dec 9 2026): drives, memory and processor errors, crashes, temperatures.
// Windows: a SYSTEM task ("PAN Health", health/health-win.ps1) reads what needs admin rights every 6 hours
// into C:\ProgramData\PAN\health.json; this only reads that file. Linux: worked out here every 6 hours from
// udisks (drive SMART), the kernel log, sensors and nvidia-smi. Sent with the heartbeat as `health`;
// the hub says when something is wrong (service/src/health-check.js). Reads only.
import { execFile } from 'child_process';
import fs from 'fs';

const WIN = process.platform === 'win32';
const EVERY_MS = 6 * 3600_000;
const run = (cmd, args, ms = 15000) => new Promise((res) => {
  try { execFile(cmd, args, { timeout: ms, windowsHide: true, encoding: 'utf8', maxBuffer: 8 << 20 }, (e, out) => res(e && !out ? '' : String(out || ''))); } catch { res(''); }
});

function readWindows() {
  try { return JSON.parse(fs.readFileSync('C:\\ProgramData\\PAN\\health.json', 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

/** Pure: the fields of `udisksctl info -d <drive>` that tell health. */
export function udisksFields(text) {
  const get = (k) => { const m = new RegExp(`^[ \\t]*${k}:[ \\t]*(.*)$`, 'm').exec(text); return m ? m[1].trim() : null; };
  const n = (v) => (v != null && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null);
  const tempK = n(get('SmartTemperature'));
  return {
    model: get('Model'), size_gb: n(get('Size')) ? Math.round(n(get('Size')) / 1e9) : null,
    critical_warning: get('SmartCriticalWarning') || '', selftest: get('SmartSelftestStatus'),
    failing: get('SmartFailing') === 'true', bad_sectors: n(get('SmartNumBadSectors')),
    power_on_hours: n(get('SmartPowerOnHours')) ?? (n(get('SmartPowerOnSeconds')) != null ? Math.round(n(get('SmartPowerOnSeconds')) / 3600) : null),
    temp_c: tempK ? Math.round(tempK - 273.15) : null,
  };
}

/** Pure: kernel-log lines that mean hardware trouble, counted by kind. */
export function kernelTrouble(log) {
  const kinds = { memory_errors: /EDAC|ecc error|Memory failure|Hardware Error.*memory/i, cpu_machine_checks: /mce:|Machine check|Hardware Error/i,
    disk_errors: /I\/O error|nvme.*(timeout|error|reset)|ata\d+.*(failed|error)|blk_update_request/i, gpu_errors: /NVRM: Xid/i };
  const out = {}; const last = {};
  for (const line of String(log || '').split('\n')) for (const [k, re] of Object.entries(kinds)) if (re.test(line)) { out[k] = (out[k] || 0) + 1; last[k] = line.slice(0, 200); }
  return { counts: out, last };
}

async function readLinux() {
  const disks = [];
  for (const name of (await run('lsblk', ['-dn', '-o', 'NAME,TYPE'])).split('\n').filter((l) => /\sdisk$/.test(l)).map((l) => l.split(/\s+/)[0])) {
    const blk = await run('udisksctl', ['info', '-b', `/dev/${name}`]);
    const drive = /Drive:\s+'\/org\/freedesktop\/UDisks2\/drives\/([^']+)'/.exec(blk)?.[1];
    if (drive) disks.push({ dev: name, ...udisksFields(await run('udisksctl', ['info', '-d', drive])) });
  }
  const k = kernelTrouble(await run('journalctl', ['-k', '--since', '-7d', '--no-pager', '-q', '-p', 'warning'], 30000));
  const boots = (await run('journalctl', ['--list-boots', '--no-pager', '-q'], 20000)).trim().split('\n').filter(Boolean).length;
  const sensors = await run('sensors', ['-j']);
  let cpuTemp = null;
  try { const j = JSON.parse(sensors); for (const [chip, v] of Object.entries(j)) if (/k10temp|coretemp|zenpower/.test(chip)) { for (const f of Object.values(v)) if (f && typeof f === 'object') for (const [kk, t] of Object.entries(f)) if (/_input$/.test(kk)) cpuTemp = Math.max(cpuTemp ?? 0, Math.round(t)); } } catch {}
  const gpus = (await run('nvidia-smi', ['--query-gpu=name,temperature.gpu,ecc.errors.uncorrected.volatile.total', '--format=csv,noheader,nounits'])).split('\n').filter(Boolean)
    .map((l) => { const p = l.split(/,\s*/); return { name: p[0], temp_c: Number(p[1]), ecc_uncorrected: /^\d+$/.test(p[2] || '') ? Number(p[2]) : null }; });
  return { at: new Date().toISOString(), os: 'linux', disks, kernel_7d: k.counts, kernel_last: k.last, boots_listed: boots, cpu_temp_c: cpuTemp, gpus };
}

let last = { at: 0, v: null }; let taking = null;
/** The newest health reading; taken again in the background every 6 hours (Windows: the file is read each time). */
export function healthCached() {
  if (WIN) return readWindows();
  if (!taking && Date.now() - last.at >= EVERY_MS) taking = readLinux().then((v) => { last = { at: Date.now(), v }; }).catch(() => {}).finally(() => { taking = null; });
  return last.v;
}

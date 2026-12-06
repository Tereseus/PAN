// The voice reader stays in memory (board 1255, Dec 5). The keep warm (voice-reader.js, every 2 min)
// still found Syrinx cold 5 times from Dec 3 to Dec 5: one model step took 1.5 to 6.6 s instead of
// well under a second. The hub runs close to full (29 GB, about 5 GB free, 12 GB of page file in use,
// peak 44 GB), and Windows takes pages from a process's working set whenever another one needs
// memory. The model file is mapped, so its pages are clean and are the first to go; two minutes is
// plenty of time for that. Locking does not work here: llama-server's own mlock fails on the hub
// (VirtualLock "Invalid access to memory location", tried again Dec 6 with -lm mlock).
//
// What does: a hard minimum working set (SetProcessWorkingSetSizeEx, QUOTA_LIMITS_HARDWS_MIN_ENABLE).
// Windows then never trims the process below that size, so once the keep warm or a turn has touched
// the model, it stays in RAM. Set from outside, on the process that listens on the reader's port,
// once each time a Craft starts or the reader is launched. Needs no admin rights (checked on the hub:
// set True, flags 9). Windows only; elsewhere it does nothing.
import { execFile } from 'child_process';
import { statSync } from 'fs';

/**
 * Pure: the minimum working set in MB for a model server: the model file plus room for its cache
 * and compute buffers (the reader holds about 540 MB of its own beside the 1.2 GB file).
 */
export function residentMinMB(fileBytes, extraMB = 600) {
  const mb = Math.ceil(Number(fileBytes || 0) / 1048576);
  return mb > 0 ? mb + extraMB : 0;
}

/** Pure: the PowerShell that sets a hard minimum on whatever listens on the port, and reads it back. */
export function residentScript(port, minMB, maxMB = 8192) {
  const p = Math.floor(Number(port)), mn = Math.floor(Number(minMB)), mx = Math.max(Math.floor(Number(maxMB)), mn + 256);
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class PanWs {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint a, bool i, int p);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetProcessWorkingSetSizeEx(IntPtr h, UIntPtr mn, UIntPtr mx, uint f);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessWorkingSetSizeEx(IntPtr h, out UIntPtr mn, out UIntPtr mx, out uint f);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}
"@
$c = Get-NetTCPConnection -State Listen -LocalPort ${p} -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $c) { 'none'; exit 0 }
$h = [PanWs]::OpenProcess(0x0500, $false, [int]$c.OwningProcess)
if ($h -eq [IntPtr]::Zero) { "open-failed $($c.OwningProcess)"; exit 0 }
$ok = [PanWs]::SetProcessWorkingSetSizeEx($h, [UIntPtr]([uint64]${mn} * 1MB), [UIntPtr]([uint64]${mx} * 1MB), 0x9)
$e = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
$a = [UIntPtr]::Zero; $b = [UIntPtr]::Zero; $f = 0
[void][PanWs]::GetProcessWorkingSetSizeEx($h, [ref]$a, [ref]$b, [ref]$f)
[void][PanWs]::CloseHandle($h)
"pid $($c.OwningProcess) set $ok err $e min $([uint64]$a / 1MB) flags $f"
`;
}

/**
 * Keep the model server on this port in RAM: a hard minimum working set of the model file's size
 * plus room for its buffers. Resolves to the PowerShell's one line, or '' (not Windows, no file,
 * failure). Never throws.
 */
export function keepResident(port, modelFile, { label = 'model server' } = {}) {
  if (process.platform !== 'win32') return Promise.resolve('');
  let size = 0;
  try { size = statSync(modelFile).size; } catch { return Promise.resolve(''); }
  const minMB = residentMinMB(size);
  if (!minMB) return Promise.resolve('');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', residentScript(port, minMB)],
      { windowsHide: true, timeout: 30_000 }, (err, stdout) => {
        const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
        if (err) console.warn(`[keep-resident] ${label} on :${port}: ${err.message.split('\n')[0]}`);
        else console.log(`[keep-resident] ${label} on :${port} kept in RAM, at least ${minMB} MB: ${line}`);
        resolve(err ? '' : line);
      });
  });
}

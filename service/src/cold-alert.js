// A voice model that had gone cold says so (the owner, Dec 4 2026, in the car): his first question
// after a quiet night waited 44 s, because the hub had put Gemma's memory on the disk (page file at
// 13.8 GB, peak 44 GB; Ollama held a second copy of moondream for good next to ΠAN's own photo
// reader) and it read his prompt at 15 tokens a second instead of about 380. Nothing told anyone.
//
// The keep warm timers (voice-reader.js, hub-llm.js) time their one step of the model. A step that
// takes far longer than it should means the model was put away. Then this writes an alert and a
// note in the ΠΑΝ thread, at most once an hour per server, with the memory picture: free memory and
// the processes holding the most, so the cause has a name.
import { freemem, totalmem, platform } from 'os';
import { execFile } from 'child_process';

// One warm step re-reads a cached prompt and writes one token: about 50 to 300 ms on the hub.
export const COLD_MS = 5000;
const EVERY_MS = 60 * 60_000;
const _last = new Map();

/** Pure: whether a warm step's time means the model had been put away. */
export function wentCold(ms) {
  return Number.isFinite(ms) && ms >= COLD_MS;
}

/** Pure: the alert's text. top: [{ name, mb }] biggest first. */
export function coldText(server, ms, freeGb, totalGb, top = []) {
  const who = top.slice(0, 6).map((p) => `${p.name} ${Math.round(p.mb / 1024 * 10) / 10} GB`).join(', ');
  return {
    title: `The ${server} had gone cold: one step took ${(ms / 1000).toFixed(1)} s`,
    detail: `The machine put this model's memory away while it sat idle, so his next turn would have read from disk. `
      + `Free memory now ${freeGb.toFixed(1)} of ${totalGb.toFixed(1)} GB.${who ? ` Holding the most: ${who}.` : ''}`,
  };
}

function topProcesses() {
  if (platform() !== 'win32') return Promise.resolve([]);
  const ps = 'Get-Process | Sort-Object PagedMemorySize64 -Descending | Select-Object -First 6 | ForEach-Object { "{0}|{1}" -f $_.ProcessName, [int]($_.PagedMemorySize64/1MB) }';
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 15_000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).trim().split(/\r?\n/).map((l) => { const [name, mb] = l.split('|'); return { name, mb: +mb }; }).filter((p) => p.name));
    });
  });
}

/** Called by a keep warm timer with how long its step took. Never throws. */
export async function noteWarmStep(server, ms) {
  try {
    if (!wentCold(ms)) return false;
    console.warn(`[cold-alert] ${server}: a warm step took ${ms} ms (it had gone cold)`);
    if (Date.now() - (_last.get(server) || 0) < EVERY_MS) return true;
    _last.set(server, Date.now());
    const { title, detail } = coldText(server, ms, freemem() / 2 ** 30, totalmem() / 2 ** 30, await topProcesses());
    try { const { createAlert } = await import('./routes/dashboard.js'); createAlert({ alert_type: 'model_cold', severity: 'warning', title, detail }); } catch {}
    try { const { panNotify } = await import('./pan-notify.js'); panNotify('steward', title, detail, { severity: 'warning' }); } catch {}
    return true;
  } catch { return false; }
}

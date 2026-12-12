// The hub's Tailscale adapter without its address (task 1359).
//
// Dec 9 2026 the hub restarted at 08:38 and Windows gave the Tailscale adapter only a link-local
// address (169.254.x) while `tailscale ip` still gave its 100.x address. pan-link lists the hub's
// addresses from the OS, so for a day and a half no device was told the hub's Tailscale address:
// the car unit on the phone's cable never shook hands and its screen said the computer is not
// answering. Restarting the Tailscale service gave the address back.
//
// Every minute this reads the adapters from the OS (no tailscale.exe: see the note on the IP cache
// in server.js about stuck tailscale.exe children). When an adapter named Tailscale is there with
// IPv4 but none of it in the tailnet range (100.x, the shared range Tailscale uses) for two checks in a row, it restarts the Tailscale service.
// At most once in 30 minutes. An adapter that is gone (Tailscale stopped or logged out on
// purpose) is left alone.
import { networkInterfaces } from 'os';
import { spawn } from 'child_process';

const EVERY_MS = 60_000;
const MISSES_BEFORE_RESTART = 2;
const RESTART_GAP_MS = 30 * 60_000;

/** True for an address in Tailscale's range: first part 100, second 64 to 127. */
export function inTailnet(address) {
  const [a, b] = String(address).split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

export function tailnetState(ifaces = networkInterfaces(), inRange = inTailnet) {
  let adapter = false;
  for (const [name, list] of Object.entries(ifaces || {})) {
    if (!/tailscale/i.test(name)) continue;
    const v4 = (list || []).filter((n) => n.family === 'IPv4' || n.family === 4);
    if (!v4.length) continue;
    adapter = true;
    for (const n of v4) {
      if (inRange(n.address)) return 'ok';
    }
  }
  return adapter ? 'no-address' : 'no-adapter';
}

// One step of the watch, kept apart from timers so a test can drive it.
export function makeWatch({ now = () => Date.now(), read = () => tailnetState(), restart, log = console.log } = {}) {
  let misses = 0;
  let lastRestart = -Infinity;
  return function step() {
    const s = read();
    if (s !== 'no-address') { misses = 0; return s; }
    misses += 1;
    if (misses < MISSES_BEFORE_RESTART) return 'waiting';
    if (now() - lastRestart < RESTART_GAP_MS) return 'held';
    lastRestart = now();
    misses = 0;
    log('[tailnet] the Tailscale adapter has no 100.x address: restarting the Tailscale service');
    restart();
    return 'restarted';
  };
}

function restartTailscaleService() {
  let p;
  try {
    p = spawn('powershell', ['-NoProfile', '-Command', 'Restart-Service Tailscale -Force'], { windowsHide: true, stdio: 'ignore' });
    p.on('error', (e) => console.log(`[tailnet] restart failed: ${e.message}`));
    p.on('close', (code) => console.log(`[tailnet] Tailscale service restart finished (${code})`));
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 60_000).unref();
  } catch (e) {
    console.log(`[tailnet] restart failed: ${e.message}`);
  }
}

let _timer = null;
export function startTailnetWatch() {
  if (_timer || process.platform !== 'win32') return;
  const step = makeWatch({ restart: restartTailscaleService });
  _timer = setInterval(() => { try { step(); } catch {} }, EVERY_MS);
  _timer.unref?.();
}

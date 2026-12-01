// Never a cold read (board 1173): the voice slot's cache of a model server is saved to disk now and
// then, and put back when the server starts again, so the first turn after a restart, a crash or a
// reboot reads only what is new instead of the whole fixed block (about 16 s on the hub before).
//
// llama-server does the work: --slot-save-path <dir> on its command line, then
// POST /slots/0?action=save|restore {"filename"}. The file is only good for the same model file,
// the same build and the same cache settings, so its name carries the model and the server's
// build, and a restore the server refuses is simply skipped: the turn reads cold as before.
// Gemma has sliding window layers: a restore can say it worked and still read everything again
// unless the server runs with --swa-full (it does, steward.js). The reads rows in voice-timing
// (board 1171: fresh vs cached) show whether a restore really saved the read.
import { mkdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';
import { getDataDir } from './platform.js';

export const SLOT_DIR = join(getDataDir(), 'slots');
const SAVE_EVERY_MS = 10 * 60_000; // a save writes about 20 to 60 MB: not after every turn
const SAVE_AFTER_MS = 15_000;      // wait for the server to be idle after the turn

export function slotDir() {
  try { mkdirSync(SLOT_DIR, { recursive: true }); } catch {}
  return SLOT_DIR;
}

/** The file name for a server's voice slot: model and build in the name, nothing else. */
export function slotFile(name, model, build = '') {
  const clean = (s) => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${clean(name)}--${clean(model)}${build ? `--${clean(build)}` : ''}.slot0.bin`;
}

async function post(port, action, filename, timeoutMs) {
  const r = await fetch(`http://127.0.0.1:${port}/slots/0?action=${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename }), signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.error?.message || `${action} ${r.status}`);
  return body;
}

/** The server's build ("b1-39febd2ad"), from /props, or ''. */
export async function serverBuild(port) {
  return (await serverProps(port)).build;
}
/** { build, model }: the server's build and the file name of the model it runs ('' when unknown). */
export async function serverProps(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(3000) });
    const j = await r.json();
    const file = String(j?.model_path || '').split(/[\\/]/).pop();
    return { build: String(j?.build_info || j?.system_fingerprint || ''), model: file.replace(/^sha256-/, '').slice(0, 16) };
  } catch { return { build: '', model: '' }; }
}

/** Put the saved voice slot back. Resolves with what the server said, or null when nothing was put back. */
export async function restoreSlot(port, filename) {
  if (!existsSync(join(SLOT_DIR, filename))) return null;
  try {
    const r = await post(port, 'restore', filename, 60_000);
    console.log(`[slot-keep] :${port} slot 0 restored from ${filename} (${r?.n_restored ?? '?'} tokens, ${Math.round(r?.timings?.restore_ms ?? 0)} ms)`);
    return r;
  } catch (e) {
    console.log(`[slot-keep] :${port} restore of ${filename} skipped: ${e.message}`);
    return null;
  }
}

const _last = new Map();   // port -> last save time
const _timers = new Map(); // port -> pending save
/** Save the voice slot a little after a voice turn, at most every 10 minutes per server. */
export function saveSlotSoon(port, filename, { now = Date.now(), busy = () => false } = {}) {
  if (!filename || _timers.has(port)) return false;
  if (now - (_last.get(port) || 0) < SAVE_EVERY_MS) return false;
  const t = setTimeout(async () => {
    _timers.delete(port);
    if (busy()) return; // a turn is running: the next one tries again
    _last.set(port, Date.now());
    try {
      slotDir();
      const r = await post(port, 'save', filename, 60_000);
      let mb = 0;
      try { mb = Math.round(statSync(join(SLOT_DIR, filename)).size / 1e6); } catch {}
      console.log(`[slot-keep] :${port} slot 0 saved to ${filename} (${r?.n_saved ?? '?'} tokens, ${mb} MB, ${Math.round(r?.timings?.save_ms ?? 0)} ms)`);
    } catch (e) {
      console.log(`[slot-keep] :${port} save skipped: ${e.message}`);
    }
  }, SAVE_AFTER_MS);
  t.unref?.();
  _timers.set(port, t);
  return true;
}

const _builds = new Map(); // port -> { at, build }
/** After a voice turn on a server: save its voice slot soon (build looked up once a minute). */
export async function keepVoiceSlot(port, name) {
  let b = _builds.get(port);
  if (!b || Date.now() - b.at > 60_000) { b = { at: Date.now(), ...(await serverProps(port)) }; _builds.set(port, b); }
  if (!b.model) return;
  saveSlotSoon(port, slotFile(name, b.model, b.build), { busy: () => (globalThis.__panTurnsRunning || 0) > 0 });
}

/** Tests only. */
export function _resetSlotKeep() { for (const t of _timers.values()) clearTimeout(t); _timers.clear(); _last.clear(); _builds.clear(); }

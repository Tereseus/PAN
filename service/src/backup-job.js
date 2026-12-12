// Daily backup of the hub's database to one of the person's linked computers (board 1305).
//
// Everything here gives way to him: it only works between 01:00 and 07:00 hub time (the setting
// backup_window, "from-to" in hours, changes that; "0-24" is any time), and only
// when no voice turn is running and none has ended in the last 15 minutes. On Dec 7 the first
// copy (13 GB) went to the Mint at full speed over the hub's Wi-Fi in the evening and his turns
// failed ("your computer isn't answering"), so the move is now slow, in pieces and stoppable:
//
// 1. Snapshot. In the window and quiet, the hub makes an encrypted copy of pan.db
//    (backup-snapshot.cjs, its own low priority process) and keeps the newest one in data/backups.
// 2. Hand-off. When the setting backup_device names a linked computer, the hub tells its
//    pan-client (command backup_store) the name, size, sha256 and a fetch link. The client answers
//    at once and fetches in the background.
// 3. Pieces. The client asks for the file in Range pieces (GET /api/v1/replication/fetch/:token).
//    The hub sends a piece only in the window and when he is quiet, at most 1.5 MB/s, and cuts a
//    piece short the moment a turn starts; otherwise it answers 503 with Retry-After. The client
//    keeps what it got in <name>.part and goes on from there, also after a restart.
// 4. Done. The client checks size and sha256, names the file, keeps its newest three and reports
//    back (POST /api/v1/replication/stored). The setting backup_last holds where each run got to.
//
// The copy stays encrypted with pan.key, which never leaves the hub: a restore needs that key.
import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { setPriority, constants as osConstants } from 'os';
import { request as httpRequest } from 'http';
import { get, run, DB_PATH } from './db.js';
import { getDataDir } from './platform.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const BACKUP_DIR = join(getDataDir(), 'backups');
export const WINDOW = { from: 1, to: 7 };   // hub local hours, [from, to); the setting backup_window changes it
export const QUIET_MS = 15 * 60_000;        // no voice turn for this long
export const PIECE_BYTES = 8 << 20;         // one Range piece
export const RATE_BYTES_S = 1.5e6;          // at most this fast
const CHECK_EVERY_MS = 10 * 60_000;
const TRIES_A_NIGHT = 3;
const RETRY_AFTER_MS = 3 * 3600_000;        // after a failed run
const SENDING_DAYS = 3;                     // a copy still on its way is not replaced for this long
const TOKEN_TTL_MS = 7 * 24 * 3600_000;
const KEEP_ON_DEVICE = 3;

const log = (m) => console.log(`[Backup] ${m}`);

// ── Settings ─────────────────────────────────────────────────────────────────
function setting(key) {
  try { const v = get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value; return v == null ? null : String(v).replace(/^"|"$/g, ''); } catch { return null; }
}
function saveSetting(key, value) {
  try { run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { ':k': key, ':v': value }); } catch (e) { log(`could not save ${key}: ${e.message}`); }
}
const readJson = (key) => { try { return JSON.parse(setting(key) || 'null'); } catch { return null; } };
export function lastBackup() { return readJson('backup_last'); }
function saveLast(rec) { saveSetting('backup_last', JSON.stringify(rec)); }

// ── When he may be disturbed: never ──────────────────────────────────────────
// A new Craft has no turn on record: its start counts as the last turn.
const startedAt = Date.now();
/** "from-to" in whole hours, e.g. "1-7" or "0-24" (any time). Anything else: the default. */
export function parseWindow(text) {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(String(text || ''));
  if (!m) return WINDOW;
  const from = Number(m[1]), to = Number(m[2]);
  return from < to && to <= 24 ? { from, to } : WINDOW;
}
export function currentWindow() { return parseWindow(setting('backup_window')); }
export function inWindow(now = new Date(Date.now()), win = currentWindow()) {
  const h = now.getHours();
  return h >= win.from && h < win.to;
}
export function quietNow({ now = Date.now(), turnsRunning = globalThis.__panTurnsRunning || 0,
  turnEndedAt = Math.max(globalThis.__panTurnEndedAt || 0, startedAt) } = {}) {
  return turnsRunning === 0 && now - turnEndedAt >= QUIET_MS;
}
/** Seconds to wait before asking again: until the window opens, or until 15 quiet minutes. */
export function waitSeconds(now = new Date(Date.now()), win = currentWindow()) {
  if (!inWindow(now, win)) {
    const open = new Date(now); open.setHours(win.from, 0, 0, 0);
    if (open <= now) open.setDate(open.getDate() + 1);
    return Math.min(3600, Math.ceil((open - now) / 1000));
  }
  return Math.ceil(QUIET_MS / 1000);
}

// ── Fetch link (lives in settings, so a Craft swap keeps it) ─────────────────
export function makeFetchToken(file, { now = Date.now(), ttlMs = TOKEN_TTL_MS } = {}) {
  const token = randomBytes(32).toString('hex');
  saveSetting('backup_fetch', JSON.stringify({ token, name: file.name, size: file.size, expires: now + ttlMs }));
  return token;
}
/** The file a token opens, or null. Good for many pieces until it expires or the copy is stored. */
export function checkFetchToken(token, { now = Date.now(), fetch = readJson('backup_fetch') } = {}) {
  if (!fetch || !token || String(token) !== fetch.token || fetch.expires < now) return null;
  const path = join(BACKUP_DIR, fetch.name);
  return existsSync(path) ? { ...fetch, path } : null;
}

/** First and last byte of the piece asked for (Range: bytes=N- or bytes=N-M), or null. */
export function pieceOf(range, size, piece = PIECE_BYTES) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(String(range || 'bytes=0-'));
  if (!m) return null;
  const start = Number(m[1]);
  if (!(start < size)) return null;
  const want = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return { start, end: Math.min(want, start + piece - 1) };
}

/** GET /fetch/:token — one piece, only when he is quiet, paced, cut short when he speaks. */
export function serveFetch(req, res) {
  const f = checkFetchToken(req.params.token);
  if (!f) return res.status(404).json({ error: 'no such backup link' });
  if (!inWindow() || !quietNow()) {
    res.setHeader('Retry-After', String(waitSeconds()));
    return res.status(503).json({ error: 'waiting for a quiet moment', retry_after_s: waitSeconds() });
  }
  const size = statSync(f.path).size;
  const p = pieceOf(req.headers.range, size);
  if (!p) { res.setHeader('Content-Range', `bytes */${size}`); return res.status(416).end(); }
  res.status(206);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Range', `bytes ${p.start}-${p.end}/${size}`);
  res.setHeader('Content-Length', String(p.end - p.start + 1));
  const t0 = Date.now();
  let sent = 0;
  const stream = createReadStream(f.path, { start: p.start, end: p.end, highWaterMark: 64 << 10 });
  stream.on('data', (d) => {
    if (!quietNow({ turnEndedAt: Math.max(globalThis.__panTurnEndedAt || 0, Date.now() - QUIET_MS) })) {
      // a turn started: stop now; the computer keeps what it has and asks again later
      stream.destroy(); res.destroy(); return;
    }
    sent += d.length;
    if (!res.write(d)) { stream.pause(); res.once('drain', pace); } else pace();
    function pace() {
      const ahead = sent / RATE_BYTES_S * 1000 - (Date.now() - t0);
      if (ahead > 0) { stream.pause(); setTimeout(() => stream.resume(), ahead); } else stream.resume();
    }
  });
  stream.on('end', () => res.end());
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
}

/** POST /stored — the computer reports the copy is in place (or that it gave up). */
export function storedReport(body = {}) {
  const fetch = readJson('backup_fetch');
  if (!fetch || body.token !== fetch.token) return { ok: false, error: 'unknown backup' };
  const last = lastBackup() || {};
  if (last.name !== fetch.name) return { ok: false, error: 'not the copy being sent' };
  if (body.ok && body.sha256 === last.sha256 && Number(body.size) === last.size) {
    Object.assign(last, { state: 'stored', ok: true, device_path: body.path || null, stored_at: new Date().toISOString(), error: undefined });
    saveSetting('backup_fetch', 'null');
    log(`${last.device} has ${last.name} at ${last.device_path}, checksum matched`);
  } else {
    Object.assign(last, { state: 'failed', ok: false, error: body.error || 'size or checksum did not match' });
    log(`${last.device} could not store ${last.name}: ${last.error}`);
  }
  saveLast(last);
  return { ok: true };
}

// ── Names and keeping ────────────────────────────────────────────────────────
// Only the daily copies match; pan-pre-restore-* and anything else in the folder is left alone.
export const DAILY = /^pan-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.db$/;
export function dailyName(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `pan-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.db`;
}
/** Unfinished copies (and their journals) left in the folder. */
export function strayParts(names) {
  return names.filter((n) => /^pan-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.db\.part(-journal)?$/.test(n));
}
/** Names to delete so only the newest `keep` daily copies stay. */
export function beyondKeep(names, keep) {
  return names.filter((n) => DAILY.test(n)).sort().reverse().slice(Math.max(0, keep));
}
export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path, { highWaterMark: 4 << 20 }).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// ── What the nightly check does ──────────────────────────────────────────────
const nightOf = (d, win = currentWindow()) => { const x = new Date(d); x.setHours(x.getHours() - win.from); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
/** 'snapshot' (make today's copy), 'resend' (tell the computer again to go on fetching), or null. */
export function nextStep({ now = new Date(), last = null, triesTonight = 0, resentTonight = false, quiet = true, device = null, win = currentWindow() } = {}) {
  if (!inWindow(now, win) || !quiet) return null;
  if (last?.state === 'sending' && now - new Date(last.at) < SENDING_DAYS * 86_400_000) {
    return device && !resentTonight ? 'resend' : null;
  }
  if (last?.at && nightOf(last.at, win) === nightOf(now, win) && (last.ok || last.state === 'sending')) return null;
  if (triesTonight >= TRIES_A_NIGHT) return null;
  if (last && !last.ok && last.state !== 'sending' && last.at && now - new Date(last.at) < RETRY_AFTER_MS) return null;
  return 'snapshot';
}

// ── The run ──────────────────────────────────────────────────────────────────
function snapshot(out) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(HERE, 'backup-snapshot.cjs'), DB_PATH, out], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try { setPriority(child.pid, osConstants.priority.PRIORITY_LOW); } catch {}
    let so = '', se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(so.trim()) : reject(new Error(se.trim().split('\n').pop() || `snapshot exited ${code}`))));
  });
}

// Through the Carrier, which holds the pan-client connections. The client answers at once.
function sendToDevice(device, body) {
  const carrierPort = parseInt(process.env.PAN_CARRIER_INTERNAL_PORT) || 17760;
  const payload = JSON.stringify({ device_id: device, type: 'backup_store', timeout_ms: 30_000, ...body });
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: carrierPort, path: '/api/carrier/client-send', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (r) => {
      let data = '';
      r.on('data', (d) => (data += d));
      r.on('end', () => {
        let j = {};
        try { j = JSON.parse(data); } catch {}
        if (r.statusCode !== 200 || j.ok === false) return reject(new Error(j.error || `carrier said ${r.statusCode}`));
        const res = j.result ?? j;
        if (res?.ok === false || res?.error) return reject(new Error(res.error || 'the computer said no'));
        resolve(res);
      });
      r.on('error', reject);
    });
    req.setTimeout(60_000, () => req.destroy(new Error('no answer from the computer')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function handOff(rec) {
  const token = makeFetchToken({ name: rec.name, size: rec.size });
  await sendToDevice(rec.device, { name: rec.name, size: rec.size, sha256: rec.sha256,
    path: `/api/v1/replication/fetch/${token}`, report: '/api/v1/replication/stored', token, keep: KEEP_ON_DEVICE });
  log(`${rec.device} is fetching ${rec.name} in pieces`);
}

let running = null;
export function runBackup({ why = 'asked' } = {}) {
  if (running) return running;
  running = (async () => {
    const t0 = Date.now();
    const rec = { at: new Date().toISOString(), why, ok: false, state: 'copying' };
    try {
      mkdirSync(BACKUP_DIR, { recursive: true });
      // A copy cut off earlier (a Craft swap ends its process) leaves a .part of up to 13 GB.
      for (const f of strayParts(readdirSync(BACKUP_DIR))) { try { unlinkSync(join(BACKUP_DIR, f)); log(`removed unfinished ${f}`); } catch {} }
      const name = dailyName();
      const part = join(BACKUP_DIR, name + '.part');
      log(`copy of the database starting (${why})`);
      await snapshot(part);
      const final = join(BACKUP_DIR, name);
      renameSync(part, final);
      rec.snapshot_ms = Date.now() - t0;
      rec.name = name;
      rec.size = statSync(final).size;
      rec.sha256 = await sha256File(final);
      log(`copy ready: ${name}, ${(rec.size / 1e9).toFixed(2)} GB in ${Math.round(rec.snapshot_ms / 1000)} s`);
      for (const old of beyondKeep(readdirSync(BACKUP_DIR), 1)) { try { unlinkSync(join(BACKUP_DIR, old)); log(`removed older copy ${old}`); } catch {} }
      const device = setting('backup_device');
      if (device) {
        rec.device = device;
        rec.state = 'sending';
        saveLast(rec);
        await handOff(rec);
      } else {
        rec.state = 'local';
        rec.ok = true;
        log('no backup_device set: the copy stays on the hub only');
      }
    } catch (e) {
      rec.state = 'failed';
      rec.ok = false;
      rec.error = e.message;
      log(`failed: ${e.message}`);
    }
    saveLast(rec);
    return rec;
  })().finally(() => { running = null; });
  return running;
}

let timer = null;
let night = { id: '', tries: 0, resent: false };
export function startBackupJob() {
  if (timer || process.env.PAN_DEV === '1') return;
  timer = setInterval(() => {
    if (running) return;
    const now = new Date();
    if (night.id !== nightOf(now)) night = { id: nightOf(now), tries: 0, resent: false };
    const last = lastBackup();
    const step = nextStep({ now, last, triesTonight: night.tries, resentTonight: night.resent, quiet: quietNow(), device: setting('backup_device') });
    if (step === 'snapshot') { night.tries++; runBackup({ why: 'nightly' }).catch(() => {}); }
    if (step === 'resend') {
      night.resent = true;
      handOff({ ...last, device: last.device || setting('backup_device') }).catch((e) => log(`could not reach ${last.device}: ${e.message}`));
    }
  }, CHECK_EVERY_MS);
  timer.unref?.();
}

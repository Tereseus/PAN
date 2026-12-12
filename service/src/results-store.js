// Files coming back to the hub (the compute pool, board 1353, Dec 9 2026): a job's result on another
// computer is sent up in pieces and lands in <data>/results/<job>/<name>. The way back for
// backup_store's way out (backup-job.js): the hub makes a one-time token for one file of a known size
// and SHA-256; the computer asks how much has arrived and sends the next piece (PUT with X-Offset),
// so a dropped link goes on from where it stopped; when all of it is here it is checked and named.
// File work only, all of it async, never the database: nothing here holds the thread his voice uses.
import crypto from 'crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { open, rename, stat, unlink } from 'fs/promises';
import { join } from 'path';
import { getDataDir } from './platform.js';

export const PIECE_MAX = 8 * 1024 * 1024;           // one PUT at most
export const FILE_MAX = 64 * 1024 * 1024 * 1024;     // one result file at most (64 GB)
export const TOKEN_MS = 7 * 86_400_000;              // an upload not finished in a week is forgotten

const ROOT = () => join(getDataDir(), 'results');
const BOOK = () => join(ROOT(), 'uploads.json');
const SAFE = /^[A-Za-z0-9._-]{1,120}$/;

let book = null;
function load() {
  if (book) return book;
  try { book = JSON.parse(readFileSync(BOOK(), 'utf8')); } catch { book = {}; }
  const now = Date.now();
  for (const [t, u] of Object.entries(book)) if (u.state !== 'done' && now - u.made > TOKEN_MS) delete book[t];
  return book;
}
function save() { try { mkdirSync(ROOT(), { recursive: true }); writeFileSync(BOOK(), JSON.stringify(book, null, 1)); } catch {} }

/** Pure: is this a file we take? */
export function checkAsk({ job, name, size, sha256 } = {}) {
  if (!SAFE.test(String(job || ''))) return 'job must be 1 to 120 letters, digits, dot, dash or underscore';
  if (!SAFE.test(String(name || '')) || name === '.' || name === '..') return 'name must be a plain file name';
  if (!(Number.isInteger(size) && size > 0 && size <= FILE_MAX)) return `size must be 1 byte to ${FILE_MAX} bytes`;
  if (!/^[0-9a-f]{64}$/.test(String(sha256 || ''))) return 'sha256 must be 64 hex characters';
  return null;
}

/** A one-time token for one file. { ok, token } or { ok: false, error }. */
export function newUpload(ask = {}) {
  const bad = checkAsk(ask);
  if (bad) return { ok: false, error: bad };
  load();
  const token = crypto.randomBytes(32).toString('hex');
  book[token] = { job: ask.job, name: ask.name, size: ask.size, sha256: ask.sha256, device: ask.device || null, made: Date.now(), received: 0, state: 'open' };
  save();
  return { ok: true, token, path: `/api/v1/results/put/${token}` };
}

const partOf = (u, token) => join(ROOT(), u.job, `.${token.slice(0, 16)}.part`);

/** How much of it has arrived. */
export function uploadState(token) {
  const u = load()[String(token)];
  if (!u) return null;
  return { job: u.job, name: u.name, size: u.size, received: u.received, state: u.state };
}

/** One piece at `offset`. Only the next piece is taken; finishing checks the SHA-256 and names the file. */
export async function putPiece(token, offset, buf) {
  const u = load()[String(token)];
  if (!u) return { ok: false, code: 404, error: 'no such upload' };
  if (u.state === 'done') return { ok: true, state: 'done', received: u.size };
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > PIECE_MAX) return { ok: false, code: 400, error: `a piece is 1 byte to ${PIECE_MAX} bytes` };
  if (Number(offset) !== u.received) return { ok: false, code: 409, error: 'not the next piece', received: u.received };
  if (u.received + buf.length > u.size) return { ok: false, code: 400, error: 'more than the file\'s size' };
  mkdirSync(join(ROOT(), u.job), { recursive: true });
  const part = partOf(u, token);
  const fh = await open(part, u.received === 0 ? 'w' : 'r+');
  try { await fh.write(buf, 0, buf.length, u.received); } finally { await fh.close(); }
  u.received += buf.length;
  if (u.received < u.size) { save(); return { ok: true, state: 'open', received: u.received }; }
  const hash = await new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    createReadStream(part).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
  if (hash !== u.sha256) {
    await unlink(part).catch(() => {});
    u.received = 0; save();
    return { ok: false, code: 422, error: 'the file did not match its SHA-256; send it again from the start', received: 0 };
  }
  const dest = join(ROOT(), u.job, u.name);
  if (existsSync(dest)) await unlink(dest).catch(() => {});
  await rename(part, dest);
  u.state = 'done'; u.done = Date.now(); u.file = dest; save();
  console.log(`[results] ${u.job}/${u.name} arrived from ${u.device || 'a computer'} (${u.size} bytes, checked)`);
  return { ok: true, state: 'done', received: u.size };
}

/** The finished files of one job, or of all. */
export async function listResults(job = null) {
  const out = [];
  for (const [t, u] of Object.entries(load())) {
    if (job && u.job !== job) continue;
    let bytes = u.received;
    if (u.state === 'done') { try { bytes = (await stat(u.file)).size; } catch { bytes = 0; } }
    out.push({ job: u.job, name: u.name, size: u.size, received: bytes, state: u.state, device: u.device, made: u.made, done: u.done || null, token_head: t.slice(0, 8) });
  }
  return out;
}

export function _resetForTests() { book = null; }

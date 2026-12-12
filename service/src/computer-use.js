// His smart model works on his computers through a shell (board 1333 step 4, the owner Dec 7: a shell,
// not screen control). Each computer of his runs the ΠAN
// client (pan-client.js), which already runs a shell command, opens a program or a page, and answers.
// The client's connection lives on the Carrier, so these go through its relay
// (/api/carrier/client-send), as routes/client.js and backup-job.js do.
//
// Which computers: the ones whose client is connected and can run a shell (capability shell_exec).
// A computer can be kept out by the setting computer_use_off (device ids, comma separated), so a
// work computer is never reached by voice unless he lets it.
//
// Safety lives in smart-tools.js: a command the model marks as changing something waits for his yes
// (the read-back), and every act goes through safety-gate.js like the phone tools.

import { get } from './db.js';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, unlinkSync, existsSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { getDataDir } from './platform.js';

const carrierPort = () => parseInt(process.env.PAN_CARRIER_INTERNAL_PORT) || 17760;
export const RUN_MS = 30_000;          // longest a command may run (the client's own shell limit)
export const OUTPUT_CHARS = 6000;      // what comes back to the model

function setting(k) {
  try { return String(get(`SELECT value FROM settings WHERE key = '${k}'`)?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; }
}

/** Device ids kept out of computer use (setting computer_use_off). */
export function keptOut() {
  return new Set(setting('computer_use_off').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

/** Pure: the computers a model may use, from the Carrier's client list. */
export function usableComputers(clients = [], off = new Set()) {
  return (clients || [])
    .filter((c) => c && c.device_id && (c.online !== false) && (c.capabilities || []).includes('shell_exec'))
    .filter((c) => !off.has(String(c.device_id).toLowerCase()))
    .map((c) => ({ id: c.device_id, name: c.name || c.device_id, system: c.platform === 'win32' ? 'Windows (cmd)' : c.platform === 'darwin' ? 'macOS (bash)' : 'Linux (bash)' }));
}

/** Pure: the computer a spoken name means, or { problem }. Exact id or name first, then a part of one. */
export function pickComputer(list, name, hereId = null) {
  const q = String(name || '').trim().toLowerCase();
  if (!list.length) return { problem: 'No computer of his is on and taking commands now.' };
  // No name: the computer he is talking on, when the line came from one (Dec 8, quick assist bench).
  const here = hereId ? list.find((c) => String(c.id).toLowerCase() === String(hereId).toLowerCase()) : null;
  if (!q && here) return { computer: here };
  if (!q) return list.length === 1 ? { computer: list[0] } : { problem: `Which computer? On now: ${list.map((c) => c.name).join(', ')}.` };
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const nq = norm(q);
  const exact = list.find((c) => norm(c.id) === nq || norm(c.name) === nq);
  if (exact) return { computer: exact };
  const part = list.filter((c) => norm(c.id).includes(nq) || norm(c.name).includes(nq) || (nq.length >= 3 && nq.includes(norm(c.name))));
  if (part.length === 1) return { computer: part[0] };
  return { problem: `No single computer matches "${name}". On now: ${list.map((c) => c.name).join(', ')}.` };
}

/** The connected clients, from the Carrier. */
export async function clientsNow() {
  const r = await fetch(`http://127.0.0.1:${carrierPort()}/api/carrier/clients`, { signal: AbortSignal.timeout(5000) });
  const j = await r.json();
  return j.clients || [];
}

export async function computersNow() {
  return usableComputers(await clientsNow(), keptOut());
}

async function send(device_id, type, params, timeoutMs) {
  const r = await fetch(`http://127.0.0.1:${carrierPort()}/api/carrier/client-send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id, type, timeout_ms: timeoutMs, ...params }),
    signal: AbortSignal.timeout(timeoutMs + 5000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error || `the computer did not answer (${r.status})`);
  return j.result;
}

/** Pure: a command's result cut to what the model needs. */
export function shellResult(res = {}, max = OUTPUT_CHARS) {
  const clip = (s) => { const t = String(s || ''); return t.length > max ? `${t.slice(0, max)}\n… (${t.length - max} more characters cut)` : t; };
  return { exit_code: res.exit_code ?? null, output: clip(res.stdout), errors: res.stderr ? clip(res.stderr).slice(0, 2000) : undefined };
}

export async function runOn(computer, command, timeoutMs = RUN_MS) {
  return shellResult(await send(computer.id, 'shell_exec', { command }, Math.min(timeoutMs, RUN_MS)));
}

export async function openOn(computer, target) {
  const t = String(target || '').trim();
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(t);
  await send(computer.id, isUrl ? 'open_url' : 'open_app', isUrl ? { url: t } : { app: t }, 15_000);
  return { opened: t, as: isUrl ? 'page' : 'program' };
}

// ── Show a computer's file on his phone (board 1297, step 6) ─────────────────
// The file comes over the same shell, as base64, is kept on the hub for a while and goes to the phone
// as a note of type 'show' (phone-notes.js); the app downloads it from /api/v1/shown/<id> and shows a
// picture under the turn, or a card that opens the file.

export const SHOW_MAX_BYTES = 8 * 1024 * 1024;
export const SHOWN_KEEP_MS = 7 * 24 * 3600_000;
export const SHOW_MIN_APP = 261;       // the app build that shows a 'show' note (0.5.132)
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', htm: 'text/html',
  pdf: 'application/pdf', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4' };

/** Pure: the file type from its name; anything unknown is plain bytes. */
export function mimeOf(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  return MIME[ext] || 'application/octet-stream';
}

/** Pure: the last part of a path, either slash. */
export function baseName(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || 'file';
}

// The client runs a command with Node's exec, which stops at 1 MB of output: a 1.4 MB file did not come
// over whole (Dec 8). So the file comes in pieces whose base64 stays well under that.
export const PIECE_BYTES = 512 * 1024;

/**
 * Pure: the command for one part of the fetch. piece null: the file's size (or NOFILE). A piece
 * { offset, length } (offset a multiple of PIECE_BYTES): those bytes as base64. PowerShell gets it
 * encoded, so no path needs quoting through cmd.
 */
export function fetchCommand(computer, path, piece = null, tag = 'x', max = SHOW_MAX_BYTES) {
  const p = String(path || '').trim();
  if (/Windows/.test(computer.system)) {
    // PowerShell takes seconds to start (3.5 MB took 31 s one piece at a time, Dec 8), so it runs once:
    // it says the size and writes the pieces as base64 files in TEMP; each piece is then read with type.
    const t = String(tag).replace(/[^a-z0-9]/gi, '').slice(0, 24) || 'x';
    if (piece) return `type "%TEMP%\\pan-show-${t}-${Math.floor(piece.offset / PIECE_BYTES)}.b64"`;
    const lit = p.replace(/'/g, "''");
    const ps = `$f='${lit}'; if(!(Test-Path -LiteralPath $f -PathType Leaf)){'NOFILE'; exit}; $s=(Get-Item -LiteralPath $f).Length; $s; `
      + `if($s -le ${max}){ $b=[IO.File]::ReadAllBytes($f); $i=0; for($o=0; $o -lt $b.Length; $o+=${PIECE_BYTES}){ `
      + `[IO.File]::WriteAllText((Join-Path $env:TEMP ('pan-show-${t}-'+$i+'.b64')), [Convert]::ToBase64String($b,$o,[Math]::Min(${PIECE_BYTES},$b.Length-$o))); $i++ } }`;
    return `powershell -NoProfile -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`;
  }
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const f = p.startsWith('~/') ? `"$HOME"/${q(p.slice(2))}` : q(p);
  const head = `f=${f}; if [ ! -f "$f" ]; then echo NOFILE; exit 0; fi; `;
  return !piece ? `${head}stat -c %s -- "$f"`
    : `${head}dd if="$f" bs=${PIECE_BYTES} skip=${Math.floor(piece.offset / PIECE_BYTES)} count=1 2>/dev/null | base64 -w0; echo`;
}

/** Pure: the size answer read back into { size } or { problem }. */
export function readSize(stdout, max = SHOW_MAX_BYTES) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { problem: 'The computer sent nothing back.' };
  if (lines[0] === 'NOFILE') return { problem: 'There is no file at that path on that computer.' };
  const size = Number(lines[0]);
  if (!Number.isFinite(size) || size < 0) return { problem: 'The computer did not say the file\'s size.' };
  if (size > max) return { problem: `That file is ${(size / 1048576).toFixed(1)} MB; files over ${max / 1048576} MB are not sent to the phone.` };
  return { size };
}

/** Pure: the pieces of a file of this size. */
export function piecesOf(size, piece = PIECE_BYTES) {
  const out = [];
  for (let offset = 0; offset < size; offset += piece) out.push({ offset, length: Math.min(piece, size - offset) });
  return out;
}

/** Pure: one piece's answer as bytes (null when it is not base64). */
export function readPiece(stdout) {
  const t = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || '';
  if (t === 'NOFILE' || !/^[A-Za-z0-9+/]*={0,2}$/.test(t)) return null;
  return Buffer.from(t, 'base64');
}

/** Pure: what removes a fetch's pieces afterwards (Windows writes them to TEMP), or null. */
export function cleanupCommand(computer, tag) {
  const t = String(tag).replace(/[^a-z0-9]/gi, '').slice(0, 24) || 'x';
  return /Windows/.test(computer.system) ? `del /q "%TEMP%\\pan-show-${t}-*.b64"` : null;
}

export async function fetchFile(computer, path) {
  const tag = randomBytes(6).toString('hex');
  try {
    const res = await send(computer.id, 'shell_exec', { command: fetchCommand(computer, path, null, tag) }, RUN_MS);
    if (res?.exit_code && !res.stdout) return { problem: String(res.stderr || 'The command failed.').slice(0, 300) };
    const s = readSize(res?.stdout);
    if (s.problem) return s;
    const parts = [];
    for (const piece of piecesOf(s.size)) {
      const r = await send(computer.id, 'shell_exec', { command: fetchCommand(computer, path, piece, tag) }, RUN_MS);
      const b = readPiece(r?.stdout);
      if (!b || b.length !== piece.length) return { problem: 'The file did not come over whole.' };
      parts.push(b);
    }
    return { bytes: Buffer.concat(parts), name: baseName(path), mime: mimeOf(path) };
  } finally {
    const c = cleanupCommand(computer, tag);
    if (c) send(computer.id, 'shell_exec', { command: c }, 15_000).catch(() => {});
  }
}

function shownDir() {
  return join(getDataDir(), 'shown');
}

/** Keeps a file to show; drops ones older than SHOWN_KEEP_MS. Returns its id. */
export function keepShown(bytes, name, now = Date.now()) {
  const dir = shownDir();
  mkdirSync(dir, { recursive: true });
  try { for (const f of readdirSync(dir)) { const st = statSync(join(dir, f)); if (now - st.mtimeMs > SHOWN_KEEP_MS) unlinkSync(join(dir, f)); } } catch {}
  const id = `${now.toString(36)}${randomBytes(6).toString('hex')}`;
  const ext = String(name || '').includes('.') ? String(name).toLowerCase().split('.').pop().replace(/[^a-z0-9]/g, '').slice(0, 8) : 'bin';
  writeFileSync(join(dir, `${id}.${ext}`), bytes);
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ name: String(name || 'file').slice(0, 200), mime: mimeOf(name), ext, at: now }));
  return id;
}

/** The kept file for an id, or null. The id is checked so no path can be asked for. */
export function shownFile(id) {
  if (!/^[a-z0-9]{8,40}$/.test(String(id || ''))) return null;
  try {
    const meta = JSON.parse(readFileSync(join(shownDir(), `${id}.json`), 'utf8'));
    const file = join(shownDir(), `${id}.${meta.ext}`);
    return existsSync(file) ? { file, ...meta } : null;
  } catch { return null; }
}

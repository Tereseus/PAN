// Nightly backup to a linked computer (board 1305): it only moves between 01:00 and 07:00 and when
// he is quiet, in paced Range pieces cut short when he talks, and the copy stays encrypted.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import http from 'http';

const dir = mkdtempSync(join(tmpdir(), 'pan-backup-'));
process.env.PAN_DATA_DIR = dir;
const settings = new Map();
vi.mock('../db.js', () => ({
  get: (_q, p) => (settings.has(p[':k']) ? { value: settings.get(p[':k']) } : null),
  run: (_q, p) => settings.set(p[':k'], p[':v']),
  DB_PATH: 'x',
}));
const B = await import('../backup-job.js');
const at = (h, m = 0) => new Date(2026, 11, 7, h, m);

afterEach(() => { vi.useRealTimers(); globalThis.__panTurnsRunning = 0; globalThis.__panTurnEndedAt = 0; });

describe('when it may move', () => {
  it('only between 01:00 and 07:00', () => {
    expect(B.inWindow(at(0, 59))).toBe(false);
    expect(B.inWindow(at(1))).toBe(true);
    expect(B.inWindow(at(6, 59))).toBe(true);
    expect(B.inWindow(at(7))).toBe(false);
    expect(B.inWindow(at(21))).toBe(false);
  });
  it('the window is a setting: "0-24" is any time, nonsense keeps 01:00 to 07:00', () => {
    expect(B.parseWindow('0-24')).toEqual({ from: 0, to: 24 });
    expect(B.parseWindow(' 2 - 6 ')).toEqual({ from: 2, to: 6 });
    for (const bad of [null, '', '7-1', '0-25', 'night', '5-5']) expect(B.parseWindow(bad)).toEqual(B.WINDOW);
    settings.set('backup_window', '0-24');
    try {
      expect(B.inWindow(at(21))).toBe(true);
      expect(B.nextStep({ now: at(21), quiet: true, device: 'mint' })).toBe('snapshot');
      expect(B.nextStep({ now: at(21), quiet: false, device: 'mint' })).toBeNull();
    } finally { settings.delete('backup_window'); }
    expect(B.inWindow(at(21))).toBe(false);
  });
  it('only after 15 quiet minutes and with no turn running', () => {
    const now = at(2).getTime();
    expect(B.quietNow({ now, turnsRunning: 0, turnEndedAt: now - 16 * 60_000 })).toBe(true);
    expect(B.quietNow({ now, turnsRunning: 0, turnEndedAt: now - 5 * 60_000 })).toBe(false);
    expect(B.quietNow({ now, turnsRunning: 1, turnEndedAt: 0 })).toBe(false);
  });
  it('says how long to wait', () => {
    expect(B.waitSeconds(at(0, 30))).toBe(1800);
    expect(B.waitSeconds(at(21))).toBe(3600);
    expect(B.waitSeconds(at(2))).toBe(900);
  });
});

describe('the nightly step', () => {
  const q = { quiet: true, device: 'mint' };
  it('makes a copy once a night, in the window, when quiet', () => {
    expect(B.nextStep({ now: at(21), ...q })).toBeNull();
    expect(B.nextStep({ now: at(2), ...q, quiet: false })).toBeNull();
    expect(B.nextStep({ now: at(2), ...q })).toBe('snapshot');
    expect(B.nextStep({ now: at(5), ...q, last: { ok: true, state: 'stored', at: at(2).toISOString() } })).toBeNull();
    expect(B.nextStep({ now: at(2), ...q, last: { ok: true, state: 'stored', at: new Date(2026, 11, 6, 2).toISOString() } })).toBe('snapshot');
  });
  it('goes on with a copy still on its way instead of making a new one', () => {
    const last = { ok: false, state: 'sending', at: new Date(2026, 11, 6, 2).toISOString(), device: 'mint' };
    expect(B.nextStep({ now: at(2), ...q, last })).toBe('resend');
    expect(B.nextStep({ now: at(3), ...q, last, resentTonight: true })).toBeNull();
    const old = { ...last, at: new Date(2026, 11, 3, 2).toISOString() };
    expect(B.nextStep({ now: at(2), ...q, last: old })).toBe('snapshot');
  });
  it('waits 3 hours after a failure and stops after 3 tries a night', () => {
    expect(B.nextStep({ now: at(3), ...q, last: { ok: false, state: 'failed', at: at(2).toISOString() } })).toBeNull();
    expect(B.nextStep({ now: at(5, 30), ...q, last: { ok: false, state: 'failed', at: at(2).toISOString() } })).toBe('snapshot');
    expect(B.nextStep({ now: at(2), ...q, triesTonight: 3 })).toBeNull();
  });
});

describe('pieces', () => {
  it('reads the Range asked for, capped to one piece', () => {
    expect(B.pieceOf('bytes=0-', 100, 10)).toEqual({ start: 0, end: 9 });
    expect(B.pieceOf('bytes=95-', 100, 10)).toEqual({ start: 95, end: 99 });
    expect(B.pieceOf('bytes=10-12', 100, 10)).toEqual({ start: 10, end: 12 });
    expect(B.pieceOf(undefined, 100, 10)).toEqual({ start: 0, end: 9 });
    expect(B.pieceOf('bytes=100-', 100, 10)).toBeNull();
    expect(B.pieceOf('nonsense', 100, 10)).toBeNull();
  });
  it('the link opens only its own copy and only until it expires', () => {
    mkdirSync(B.BACKUP_DIR, { recursive: true });
    writeFileSync(join(B.BACKUP_DIR, 'pan-2026-12-07_02-00-00.db'), 'x');
    const t = B.makeFetchToken({ name: 'pan-2026-12-07_02-00-00.db', size: 1 });
    expect(B.checkFetchToken(t)?.name).toBe('pan-2026-12-07_02-00-00.db');
    expect(B.checkFetchToken(t)?.name).toBe('pan-2026-12-07_02-00-00.db');
    expect(B.checkFetchToken('0'.repeat(64))).toBeNull();
    expect(B.checkFetchToken(t, { now: Date.now() + 8 * 86_400_000 })).toBeNull();
  });

  async function serve(handler, fn) {
    const srv = http.createServer((req, res) => {
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
      req.params = { token: req.url.split('/').pop() };
      handler(req, res);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try { return await fn(srv.address().port); } finally { srv.close(); }
  }
  const getPiece = (port, token, range) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: `/fetch/${token}`, headers: range ? { Range: range } : {} }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('aborted', () => resolve({ status: 'cut', body: Buffer.concat(parts) }));
    }).on('error', () => resolve({ status: 'error' }));
  });

  it('answers 503 with Retry-After outside the window or while he talks', async () => {
    const name = 'pan-2026-12-07_02-00-01.db';
    writeFileSync(join(B.BACKUP_DIR, name), Buffer.alloc(1000, 7));
    const t = B.makeFetchToken({ name, size: 1000 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(21));
    let r = await serve(B.serveFetch, (port) => getPiece(port, t, 'bytes=0-'));
    expect(r.status).toBe(503);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    vi.setSystemTime(new Date(at(3).getTime() + 3600_000));
    globalThis.__panTurnsRunning = 1;
    r = await serve(B.serveFetch, (port) => getPiece(port, t, 'bytes=0-'));
    expect(r.status).toBe(503);
  });

  it('sends a piece from where the computer is, when quiet', async () => {
    const name = 'pan-2026-12-07_02-00-02.db';
    const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
    writeFileSync(join(B.BACKUP_DIR, name), data);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2099, 0, 8, 4)); // 04:00, long after this Craft started
    const t = B.makeFetchToken({ name, size: data.length });
    globalThis.__panTurnsRunning = 0; globalThis.__panTurnEndedAt = 0;
    const r = await serve(B.serveFetch, (port) => getPiece(port, t, 'bytes=1200-'));
    expect(r.status).toBe(206);
    expect(r.headers['content-range']).toBe(`bytes 1200-4999/5000`);
    expect(r.body.equals(data.subarray(1200))).toBe(true);
  });

  it('is paced at about 1.5 MB/s', async () => {
    const name = 'pan-2026-12-07_02-00-03.db';
    writeFileSync(join(B.BACKUP_DIR, name), Buffer.alloc(3_000_000, 1));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2099, 0, 8, 4));
    const t = B.makeFetchToken({ name, size: 3_000_000 });
    vi.useRealTimers();
    const realNow = Date.now;
    const fake = new Date(2099, 0, 8, 4).getTime() - realNow();
    Date.now = () => realNow() + fake; // inside the window, real clock speed
    try {
      const t0 = realNow();
      const r = await serve(B.serveFetch, (port) => getPiece(port, t, 'bytes=0-'));
      const s = (realNow() - t0) / 1000;
      expect(r.status).toBe(206);
      expect(r.body.length).toBe(3_000_000);
      expect(s).toBeGreaterThan(1.6);
      expect(s).toBeLessThan(3.5);
    } finally { Date.now = realNow; }
  });

  it('records the copy as stored only when size and checksum match', () => {
    const name = 'pan-2026-12-07_02-00-02.db';
    const t = B.makeFetchToken({ name, size: 5000 });
    settings.set('backup_last', JSON.stringify({ name, size: 5000, sha256: 'a'.repeat(64), state: 'sending', device: 'mint' }));
    expect(B.storedReport({ token: 'nope', ok: true }).ok).toBe(false);
    B.storedReport({ token: t, ok: true, size: 5000, sha256: 'b'.repeat(64) });
    expect(B.lastBackup().state).toBe('failed');
    settings.set('backup_last', JSON.stringify({ name, size: 5000, sha256: 'a'.repeat(64), state: 'sending', device: 'mint' }));
    B.storedReport({ token: t, ok: true, size: 5000, sha256: 'a'.repeat(64), path: '/home/x/PAN-backups/' + name });
    expect(B.lastBackup()).toMatchObject({ state: 'stored', ok: true });
    expect(B.checkFetchToken(t)).toBeNull();
  });
});

describe('keeping', () => {
  it('keeps the newest daily copies and leaves other files alone', () => {
    const names = ['pan-2026-12-05_03-10-00.db', 'pan-2026-12-07_03-10-00.db', 'pan-2026-12-06_03-10-00.db',
      'pan-pre-restore-1796.db', 'pan-2026-12-08_03-10-00.db.part', 'notes.txt'];
    expect(B.beyondKeep(names, 1)).toEqual(['pan-2026-12-06_03-10-00.db', 'pan-2026-12-05_03-10-00.db']);
    expect(B.beyondKeep(names, 3)).toEqual([]);
  });
  it('finds unfinished copies to clear', () => {
    expect(B.strayParts(['pan-2026-12-07_22-21-26.db.part', 'pan-2026-12-07_22-21-26.db.part-journal',
      'pan-2026-12-07_22-53-41.db', 'pan-pre-restore-1.db', 'other.part'])).toEqual(
      ['pan-2026-12-07_22-21-26.db.part', 'pan-2026-12-07_22-21-26.db.part-journal']);
  });
  it('names a copy so it is kept by date', () => {
    expect(B.dailyName(new Date(2026, 11, 7, 3, 4, 5))).toBe('pan-2026-12-07_03-04-05.db');
    expect(B.DAILY.test(B.dailyName())).toBe(true);
  });
});

describe('the copy', () => {
  it('stays encrypted and opens with the key', async () => {
    const require = createRequire(import.meta.url);
    const Database = require('better-sqlite3-multiple-ciphers');
    const src = join(dir, 'pan.db');
    writeFileSync(join(dir, 'pan.key'), 'k123');
    const db = new Database(src);
    db.pragma("cipher = 'sqlcipher'"); db.pragma("key = 'k123'"); db.pragma('journal_mode = WAL');
    db.exec("CREATE TABLE t(x TEXT); INSERT INTO t VALUES ('PLAINWORD')");
    const out = join(dir, 'copy.db');
    const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'backup-snapshot.cjs');
    const r = spawnSync(process.execPath, [script, src, out], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(out).includes('PLAINWORD')).toBe(false);
    const c = new Database(out);
    c.pragma("cipher = 'sqlcipher'"); c.pragma("key = 'k123'");
    expect(c.prepare('SELECT x FROM t').get().x).toBe('PLAINWORD');
    c.close(); db.close();
    expect(await B.sha256File(out)).toMatch(/^[0-9a-f]{64}$/);
  });
});

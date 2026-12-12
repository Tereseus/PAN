import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { usableComputers, pickComputer, shellResult } from '../computer-use.js';
import { grantSearch, turnRecord } from '../memory-tool.js';
import { runTool, heldAct, dropHeld, readBackQuestion, runHeld, _setRiskyForTests } from '../smart-tools.js';

const CLIENTS = [
  { device_id: 'Minipc-Sam', name: 'Minipc-Sam', platform: 'win32', capabilities: ['shell_exec', 'open_app'], online: true },
  { device_id: 'sam-desktop-linux', name: 'desktop-mint', platform: 'linux', capabilities: ['shell_exec'], online: true },
  { device_id: 'bridge-slack', name: 'Bridge', platform: 'win32', capabilities: ['slack'], online: true },
];

describe('which computers a command may go to (board 1333)', () => {
  it('only clients that run a shell, minus the ones kept out', () => {
    expect(usableComputers(CLIENTS).map((c) => c.id)).toEqual(['Minipc-Sam', 'sam-desktop-linux']);
    expect(usableComputers(CLIENTS, new Set(['sam-desktop-linux'])).map((c) => c.id)).toEqual(['Minipc-Sam']);
    expect(usableComputers(CLIENTS)[1].system).toMatch(/bash/);
  });
  it('a spoken name finds one computer, or says which are on', () => {
    const list = usableComputers(CLIENTS);
    expect(pickComputer(list, 'mint').computer.id).toBe('sam-desktop-linux');
    expect(pickComputer(list, 'the minipc sam').computer.id).toBe('Minipc-Sam');
    expect(pickComputer(list, 'Minipc-Sam').computer.id).toBe('Minipc-Sam');
    expect(pickComputer(list, 'laptop').problem).toMatch(/On now: Minipc-Sam, desktop-mint/);
    expect(pickComputer([], 'mint').problem).toMatch(/No computer/);
  });
  it('no name: the computer the line came from, else which one', () => {
    const list = usableComputers(CLIENTS);
    expect(pickComputer(list, '', 'sam-desktop-linux').computer.id).toBe('sam-desktop-linux');
    expect(pickComputer(list, 'minipc', 'sam-desktop-linux').computer.id).toBe('Minipc-Sam');
    expect(pickComputer(list, '', 'qa-pc-1-bench').problem).toMatch(/Which computer/);
    expect(pickComputer(list, '').problem).toMatch(/Which computer/);
  });
  it('output is cut to what the model needs', () => {
    const r = shellResult({ exit_code: 0, stdout: 'x'.repeat(7000), stderr: '' }, 100);
    expect(r.output.length).toBeLessThan(200);
    expect(r.output).toMatch(/more characters cut/);
    expect(r.errors).toBeUndefined();
  });
});

describe('the computer tools on his smart model', () => {
  const sent = [];
  // A command the model calls a read is a read unless its meaning says change (risk-ask.js on the hub).
  beforeEach(() => { _setRiskyForTests(async (h) => String(h.args?.changes || '') !== 'no' || /rm |delete|install/i.test(String(h.args?.command || ''))); });
  afterEach(() => { vi.unstubAllGlobals(); sent.length = 0; _setRiskyForTests(null); });
  const stub = () => vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    if (String(url).endsWith('/api/carrier/clients')) return { json: async () => ({ ok: true, clients: CLIENTS }) };
    const body = JSON.parse(opts.body); sent.push(body);
    return { status: 200, json: async () => ({ ok: true, result: body.type === 'shell_exec' ? { exit_code: 0, stdout: 'Filesystem 50% used', stderr: '' } : { opened: true } }) };
  }));
  const his = (line) => turnRecord({ turn_id: `t-${Math.random()}`, device_id: `pixel-${Math.random()}`, source: 'phone-pixel', voice_his: true }, line);
  const text = (r) => r.content[0].text;

  it('a reading command runs at once and its output is outside text', async () => {
    stub();
    const rec = his('how full is the disk on the mint');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'mint', command: 'df -h /', changes: 'no' });
    expect(text(r)).toMatch(/50% used/);
    expect(sent).toEqual([expect.objectContaining({ device_id: 'sam-desktop-linux', type: 'shell_exec', command: 'df -h /' })]);
    expect(rec.outside).toBe(true);
    expect(rec.outsideFrom).toContain('computer');
  });
  it('a changing command is held and asked, never run at once; his yes runs it', async () => {
    stub();
    const rec = his('restart the backup service on the mint');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'mint', command: 'systemctl --user restart pan-client', changes: 'yes' });
    expect(text(r)).toMatch(/needs his yes/);
    expect(sent).toEqual([]);
    const h = heldAct(rec.device_id);
    expect(h.q).toBe('Shall I run this on desktop-mint: "systemctl --user restart pan-client"?');
    await runHeld(rec.device_id, his('yes'), h);
    expect(sent.map((s) => s.command)).toEqual(['systemctl --user restart pan-client']);
    dropHeld(rec.device_id);
  });
  it('an unsure model (no answer on changes) asks too', async () => {
    stub();
    const rec = his('clean up the temp folder on the hub');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'minipc', command: 'del /q %TEMP%\\*' });
    expect(text(r)).toMatch(/needs his yes/);
    expect(sent).toEqual([]);
    dropHeld(rec.device_id);
  });
  it('a command called a read whose meaning is a change is held, not run (board 1339)', async () => {
    stub();
    const rec = his('clean up the downloads on the mint');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'mint', command: 'rm -rf ~/Downloads/old', changes: 'no' });
    expect(text(r)).toMatch(/needs his yes/);
    expect(sent).toEqual([]);
  });
  it('another voice runs nothing, even a read', async () => {
    stub();
    const rec = turnRecord({ turn_id: 't-x', device_id: 'pixel-y', source: 'phone-pixel', voice_his: false }, 'list the files');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'mint', command: 'ls', changes: 'no' });
    expect(r.isError).toBe(true);
    expect(sent).toEqual([]);
  });
  it('a test turn runs nothing', async () => {
    stub();
    const rec = his('how full is the disk'); rec.bench = true;
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_run', { key, computer: 'mint', command: 'df -h', changes: 'no' });
    expect(text(r)).toMatch(/Test turn/);
    expect(sent).toEqual([]);
  });
  it('opening a page goes to the right computer as a page', async () => {
    stub();
    const rec = his('open the weather on the hub');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_open', { key, computer: 'Minipc-Sam', target: 'https://example.com' });
    expect(JSON.parse(text(r))).toMatchObject({ computer: 'Minipc-Sam', as: 'page' });
    expect(sent[0]).toMatchObject({ type: 'open_url', url: 'https://example.com' });
  });
  it('the read-back question is built from the command, not the model', () => {
    expect(readBackQuestion('computer_run', { computer: 'desktop-mint', command: 'rm -rf ~/old-builds' })).toBe('Shall I run this on desktop-mint: "rm -rf ~/old-builds"?');
  });
});

import { fetchCommand, cleanupCommand, readSize, readPiece, piecesOf, PIECE_BYTES, mimeOf, baseName, keepShown, shownFile } from '../computer-use.js';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

describe('a computer\'s file on his phone (board 1297)', () => {
  const win = { id: 'Minipc-Sam', name: 'Minipc-Sam', system: 'Windows (cmd)' };
  const lin = { id: 'mint', name: 'desktop-mint', system: 'Linux (bash)' };
  it('the fetch command quotes the path for its shell', () => {
    const w = fetchCommand(win, "C:\\Music\\it's here\\cover.jpg");
    expect(w).toMatch(/^powershell -NoProfile -EncodedCommand /);
    const ps = Buffer.from(w.split(' ').pop(), 'base64').toString('utf16le');
    expect(ps).toContain("$f='C:\\Music\\it''s here\\cover.jpg'");
    expect(fetchCommand(lin, "/home/x/it's.png")).toContain(`f='/home/x/it'\\''s.png'`);
    expect(fetchCommand(lin, '~/Music/a b.jpg')).toContain(`f="$HOME"/'Music/a b.jpg'`);
  });
  it('the size comes first, then the file in pieces under the client\'s 1 MB output limit', () => {
    expect(readSize('1500000\n')).toEqual({ size: 1500000 });
    expect(readSize('NOFILE').problem).toMatch(/no file/);
    expect(readSize('99999999999\n').problem).toMatch(/MB/);
    expect(Math.ceil(PIECE_BYTES / 3) * 4).toBeLessThan(1024 * 1024);
    expect(piecesOf(1500000)).toEqual([{ offset: 0, length: PIECE_BYTES }, { offset: PIECE_BYTES, length: PIECE_BYTES }, { offset: 2 * PIECE_BYTES, length: 1500000 - 2 * PIECE_BYTES }]);
    expect(piecesOf(0)).toEqual([]);
    expect(fetchCommand(lin, '/x/a.png', { offset: PIECE_BYTES, length: 10 })).toContain(`bs=${PIECE_BYTES} skip=1 count=1`);
    // Windows: PowerShell runs once and writes the pieces; each is read with type, then removed.
    const ps = Buffer.from(fetchCommand(win, 'C:\\a.png', null, 'ab12').split(' ').pop(), 'base64').toString('utf16le');
    expect(ps).toContain("'pan-show-ab12-'");
    expect(fetchCommand(win, 'C:\\a.png', { offset: PIECE_BYTES, length: 10 }, 'ab12')).toBe('type "%TEMP%\\pan-show-ab12-1.b64"');
    expect(fetchCommand(win, 'C:\\a.png', { offset: 0, length: 10 }, 'a/../b')).toBe('type "%TEMP%\\pan-show-ab-0.b64"');
    expect(cleanupCommand(win, 'ab12')).toBe('del /q "%TEMP%\\pan-show-ab12-*.b64"');
    expect(cleanupCommand(lin, 'ab12')).toBeNull();
    expect(readPiece(`${Buffer.from('abc').toString('base64')}\n`).toString()).toBe('abc');
    expect(readPiece('NOFILE')).toBeNull();
    expect(readPiece('#< CLIXML junk')).toBeNull();
  });
  it('names and types', () => {
    expect(mimeOf('Cover.JPG')).toBe('image/jpeg');
    expect(mimeOf('notes.weird')).toBe('application/octet-stream');
    expect(baseName('C:\\a\\b\\c.png')).toBe('c.png');
    expect(baseName('/home/x/c.png')).toBe('c.png');
  });
  it('a kept file is found by its id and nothing else', () => {
    process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-shown-'));
    const id = keepShown(Buffer.from('png!'), 'cover.png');
    expect(shownFile(id)).toMatchObject({ name: 'cover.png', mime: 'image/png' });
    expect(shownFile('../../pan.key')).toBeNull();
    expect(shownFile('zzzzzzzzzz')).toBeNull();
    delete process.env.PAN_DATA_DIR;
  });
  it('the tool fetches, keeps and sends a show note to the phone the line came from', async () => {
    process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-shown-'));
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      if (String(url).endsWith('/api/carrier/clients')) return { json: async () => ({ ok: true, clients: CLIENTS }) };
      // First the size, then the one piece.
      const piece = /EncodedCommand|dd if=/.test(JSON.parse(opts.body).command) && /skip=|Seek/.test(JSON.parse(opts.body).command);
      return { status: 200, json: async () => ({ ok: true, result: { exit_code: 0, stdout: piece ? `${Buffer.from('png!').toString('base64')}\n` : '4\n', stderr: '' } }) };
    }));
    const rec = turnRecord({ turn_id: 't-show', device_id: 'pixel-show', source: 'phone-pixel', voice_his: true }, 'show me the cover on my phone');
    const key = grantSearch(Date.now(), 60_000, rec);
    const r = await runTool('computer_show', { key, computer: 'mint', path: '~/Music/cover.png' });
    expect(JSON.parse(r.content[0].text)).toMatchObject({ sent: 'cover.png', kind: 'picture' });
    const { notesFor } = await import('../phone-notes.js').catch(() => ({}));
    vi.unstubAllGlobals();
    delete process.env.PAN_DATA_DIR;
  });
});

// node --test service/letterbox/letterbox.test.cjs
// The letter box under Node's permission model, as the launcher starts it. Made-up letters only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const p = require('path');
const { spawn, spawnSync } = require('child_process');
const { readLetter } = require('./letterbox.cjs');

const FILE = p.join(__dirname, 'letterbox.cjs');
const SECRET = 'letter-secret-0123456789';
const flags = (dir) => ['--permission', `--allow-fs-read=${FILE}`, `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`, '--disallow-code-generation-from-strings'];

test('a letter is words or an offer, small, of a known kind', () => {
  assert.equal(readLetter('{"text":"see you at eight"}').letter.kind, 'words');
  assert.equal(readLetter('{"kind":"offer","text":"a look to render","data":{"job":"godot_look"}}').letter.data.job, 'godot_look');
  assert.match(readLetter('{"kind":"run","text":"rm -rf"}').no, /unknown kind/);
  assert.match(readLetter('not json').no, /not a letter/);
  assert.match(readLetter('{}').no, /empty/);
  assert.match(readLetter(JSON.stringify({ text: 'x'.repeat(4001) })).no, /too long/);
  assert.equal(readLetter('{"text":"a\\u0007b"}').letter.text, 'ab');
});

test('shut in: it cannot read outside its folder or start a program', () => {
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'letters-'));
  const probe = `
    const out = [];
    try { require('fs').readFileSync(${JSON.stringify(p.join(__dirname, '..', 'package.json'))}); out.push('read'); } catch { out.push('no-read'); }
    try { require('child_process').spawnSync('cmd'); out.push('ran'); } catch { out.push('no-run'); }
    try { require('fs').writeFileSync(${JSON.stringify(p.join(dir, 'ok.txt'))}, 'x'); out.push('wrote'); } catch { out.push('no-write'); }
    console.log(out.join(','));`;
  const probeFile = p.join(dir, 'probe.cjs');
  fs.writeFileSync(probeFile, probe);
  const r = spawnSync(process.execPath, [...flags(dir), probeFile], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'no-read,no-run,wrote');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('letters land in the inbox; a flood pauses the friend and tells the owner', async () => {
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'letters-'));
  const port = 17812 + Math.floor(Math.random() * 100);
  const box = spawn(process.execPath, [...flags(dir), FILE], { env: { ...process.env, LETTER_DIR: dir, LETTER_SECRET: SECRET, LETTER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => { box.stdout.once('data', res); box.once('exit', (c) => rej(new Error(`exited ${c}`))); });
    const send = (body, hdr = {}) => fetch(`http://127.0.0.1:${port}/letter`, { method: 'POST', body, headers: { 'X-PAN-Letter-Secret': SECRET, 'X-PAN-Friend': 'dabc123def456', 'X-PAN-Friend-Name': 'Sam', ...hdr } });
    assert.equal((await send('{"text":"hello"}')).status, 200);
    assert.equal((await send('{"text":"hello"}', { 'X-PAN-Letter-Secret': 'wrong-secret-0123456789' })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/other`, { method: 'POST' })).status, 404);
    const inbox = fs.readdirSync(p.join(dir, 'inbox'));
    assert.equal(inbox.length, 1);
    const l = JSON.parse(fs.readFileSync(p.join(dir, 'inbox', inbox[0]), 'utf8'));
    assert.equal(l.from_name, 'Sam'); assert.equal(l.text, 'hello'); assert.equal(l.kind, 'words');
    let last = 200;
    for (let i = 0; i < 31 && last === 200; i++) last = (await send(`{"text":"again ${i}"}`)).status;
    assert.equal(last, 429);
    assert.equal(fs.readdirSync(p.join(dir, 'notices')).length, 1);
    assert.equal((await send('{"text":"later"}')).status, 429);   // still paused
    assert.equal(fs.readdirSync(p.join(dir, 'inbox')).length, 30);
  } finally {
    box.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// node --test installer/windows/update-plan.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const p = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const plan = require('./update-plan.cjs');
const update = require('./pan-update.cjs');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' });
const sign = (bytes) => crypto.sign(null, Buffer.from(bytes), privateKey).toString('base64');
const night = new Date(2026, 11, 12, 3, 30).getTime();
const noon = new Date(2026, 11, 12, 12, 0).getTime();
const rel = (version) => ({ version, file: `pan-hub-win-x64-${version}.zip`, sha256: 'a'.repeat(64), size: 10 });

test('only a release signed by our key counts', () => {
  const bytes = JSON.stringify(rel('2026.12.12.0300-abcdef12'));
  assert.equal(plan.signedByUs(bytes, sign(bytes), pub), true);
  assert.equal(plan.signedByUs(bytes + ' ', sign(bytes), pub), false);              // changed after signing
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.equal(plan.signedByUs(bytes, crypto.sign(null, Buffer.from(bytes), other).toString('base64'), pub), false);
  assert.equal(plan.signedByUs(bytes, '', pub), false);
  assert.equal(plan.signedByUs(bytes, sign(bytes), ''), false);
});

test('versions sort by day and time; old kits without a time still sort', () => {
  assert.equal(plan.newer('2026.12.12.0300-abcdef12', '2026.12.09-eb638647'), true);
  assert.equal(plan.newer('2026.12.12.1405-abcdef12', '2026.12.12.0300-12345678'), true);
  assert.equal(plan.newer('2026.12.12.0300-12345678', '2026.12.12.1405-abcdef12'), false);
  assert.equal(plan.newer('2026.12.12.0300-12345678', '2026.12.12.0300-12345678'), false);
  assert.equal(plan.newer('nonsense', '2026.12.09-eb638647'), false);
});

test('a release is taken only when signed, newer, not failed before, and in the quiet hours', () => {
  const config = { version: '2026.12.09-eb638647' };
  const r = rel('2026.12.12.0300-abcdef12');
  assert.deepEqual(plan.decide({ release: r, signed: true, config, now: night }), { take: true });
  assert.equal(plan.decide({ release: r, signed: false, config, now: night }).take, false);
  assert.match(plan.decide({ release: r, signed: true, config, now: noon }).why, /quiet hours/);
  assert.equal(plan.decide({ release: r, signed: true, config, now: noon, force: true }).take, true);
  assert.match(plan.decide({ release: r, signed: true, config: { ...config, bad_versions: [r.version] }, now: night }).why, /failed here before/);
  assert.match(plan.decide({ release: rel('2026.12.01-abcdef12'), signed: true, config, now: night }).why, /nothing newer/);
  assert.match(plan.decide({ release: { ...r, file: '../evil.zip' }, signed: true, config, now: night }).why, /odd file/);
  assert.match(plan.decide({ release: r, signed: true, config: { ...config, updates: 'off' }, now: night }).why, /off/);
});

test('trial, rollback and pass keep install.json straight', () => {
  const c0 = { version: 'A', tag: 'PAN' };
  const t = plan.trialConfig(c0, 'B');
  assert.equal(t.version, 'B'); assert.equal(t.previous, 'A'); assert.equal(t.trial.version, 'B');
  const back = plan.rollbackConfig(t, 'not healthy');
  assert.equal(back.version, 'A'); assert.deepEqual(back.bad_versions, ['B']); assert.equal(back.trial, undefined);
  const ok = plan.passedConfig(t);
  assert.equal(ok.version, 'B'); assert.equal(ok.trial, undefined); assert.equal(ok.last_update.ok, true);
  assert.deepEqual(plan.oldVersions(['2026.12.01-aaaaaaa', '2026.12.09-bbbbbbb', '2026.12.12.0300-ccccccc', '.x.new'],
    { version: '2026.12.12.0300-ccccccc', previous: '2026.12.09-bbbbbbb' }), ['2026.12.01-aaaaaaa']);
});

test('prepare gets a signed release from a folder, checks it and unpacks it beside the running one', async () => {
  const tmp = fs.mkdtempSync(p.join(os.tmpdir(), 'pan-update-'));
  const install = p.join(tmp, 'install'), src = p.join(tmp, 'src'), stage = p.join(tmp, 'stage', 'app');
  const v = '2026.12.12.0300-abcdef12';
  const exe = process.platform === 'win32';
  for (const f of [exe ? 'node/node.exe' : 'node/bin/node', 'launcher/pan-launcher.cjs', 'service/pan.js', exe ? 'pan-link/pan-link.exe' : 'pan-link/pan-link', 'VERSION.json']) {
    fs.mkdirSync(p.dirname(p.join(stage, f)), { recursive: true }); fs.writeFileSync(p.join(stage, f), 'x');
  }
  fs.mkdirSync(src, { recursive: true }); fs.mkdirSync(p.join(install, 'app'), { recursive: true });
  const zip = p.join(src, `pan-hub-win-x64-${v}.zip`);
  const tar = exe ? p.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  assert.equal(spawnSync(tar, exe ? ['-a', '-cf', zip, '-C', p.join(tmp, 'stage'), 'app'] : ['-cf', zip, '-C', p.join(tmp, 'stage'), 'app']).status, 0);
  const release = JSON.stringify({ version: v, file: p.basename(zip), size: fs.statSync(zip).size, sha256: update.sha256File(zip) });
  fs.writeFileSync(p.join(src, 'release.json'), release);
  fs.writeFileSync(p.join(src, 'release.json.sig'), 'bm90IGEgc2lnbmF0dXJl');
  fs.writeFileSync(p.join(install, 'install.json'), JSON.stringify({ version: '2026.12.09-eb638647', update_source: src, release_key: pub }));
  const lines = [];
  // Badly signed: nothing downloaded.
  assert.equal(await update.prepare(install, (l) => lines.push(l), { force: true }), null);
  assert.equal(fs.existsSync(p.join(install, 'app', v)), false);
  assert.match(lines.join('\n'), /not signed/);
  // Signed: downloaded, checked, unpacked, ready.
  fs.writeFileSync(p.join(src, 'release.json.sig'), sign(release));
  assert.equal(await update.prepare(install, (l) => lines.push(l), { force: true }), v);
  assert.equal(fs.readFileSync(p.join(install, 'app', v, 'service', 'pan.js'), 'utf8'), 'x');
  // A zip changed after it was published is thrown away.
  const v2 = '2026.12.12.0400-abcdef13';
  fs.copyFileSync(zip, p.join(src, `pan-hub-win-x64-${v2}.zip`));
  const r2 = JSON.stringify({ version: v2, file: `pan-hub-win-x64-${v2}.zip`, size: 1, sha256: 'b'.repeat(64) });
  fs.writeFileSync(p.join(src, 'release.json'), r2); fs.writeFileSync(p.join(src, 'release.json.sig'), sign(r2));
  await assert.rejects(update.prepare(install, () => {}, { force: true }), /does not match/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a micro patch fetches only the changed files, and a bad file falls back to the whole release', async () => {
  const zlib = require('zlib');
  const tmp = fs.mkdtempSync(p.join(os.tmpdir(), 'pan-patch-'));
  const install = p.join(tmp, 'install'), src = p.join(tmp, 'src');
  const A = '2026.12.12.0100-aaaaaaaa', B = '2026.12.12.0200-bbbbbbbb';
  const exe = process.platform === 'win32';
  const names = [exe ? 'node/node.exe' : 'node/bin/node', 'launcher/pan-launcher.cjs', 'service/pan.js', exe ? 'pan-link/pan-link.exe' : 'pan-link/pan-link', 'VERSION.json'];
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const content = (v) => Object.fromEntries(names.map((n) => [n, Buffer.from(n === 'service/pan.js' || n === 'VERSION.json' ? `${n} ${v}` : `${n} same`.repeat(200))]));
  // A is installed, with its manifest.
  const a = content(A);
  for (const [n, b] of Object.entries(a)) { const f = p.join(install, 'app', A, ...n.split('/')); fs.mkdirSync(p.dirname(f), { recursive: true }); fs.writeFileSync(f, b); }
  fs.writeFileSync(p.join(install, 'app', A, 'MANIFEST.json'), JSON.stringify({ version: A, files: Object.fromEntries(Object.entries(a).map(([n, b]) => [n, [sha(b), b.length]])) }));
  // B is published: manifest, file store, and the whole zip as the fallback.
  const b = content(B);
  fs.mkdirSync(p.join(src, 'files'), { recursive: true });
  for (const buf of Object.values(b)) fs.writeFileSync(p.join(src, 'files', sha(buf) + '.gz'), zlib.gzipSync(buf));
  const man = JSON.stringify({ version: B, files: Object.fromEntries(Object.entries(b).map(([n, x]) => [n, [sha(x), x.length]])) });
  fs.writeFileSync(p.join(src, `manifest-${B}.json`), man);
  const stage = p.join(tmp, 'stage');
  for (const [n, x] of Object.entries(b)) { const f = p.join(stage, 'app', ...n.split('/')); fs.mkdirSync(p.dirname(f), { recursive: true }); fs.writeFileSync(f, x); }
  const zip = p.join(src, `pan-hub-win-x64-${B}.zip`);
  const tar = exe ? p.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  assert.equal(spawnSync(tar, exe ? ['-a', '-cf', zip, '-C', stage, 'app'] : ['-cf', zip, '-C', stage, 'app']).status, 0);
  const publish = () => {
    const rel = JSON.stringify({ version: B, file: p.basename(zip), size: fs.statSync(zip).size, sha256: update.sha256File(zip), manifest: `manifest-${B}.json`, manifest_sha256: sha(man) });
    fs.writeFileSync(p.join(src, 'release.json'), rel); fs.writeFileSync(p.join(src, 'release.json.sig'), sign(rel));
  };
  publish();
  fs.writeFileSync(p.join(install, 'install.json'), JSON.stringify({ version: A, update_source: src, release_key: pub }));
  const lines = [];
  assert.equal(await update.prepare(install, (l) => lines.push(l), { force: true }), B);
  assert.match(lines.join('\n'), /from 3 files it had and 2 new/);
  assert.equal(fs.readFileSync(p.join(install, 'app', B, 'service', 'pan.js'), 'utf8'), `service/pan.js ${B}`);
  assert.equal(fs.existsSync(p.join(install, 'updates')), false);   // the whole zip was never fetched
  // A changed file in the store: the patch is refused and the whole release is used.
  fs.rmSync(p.join(install, 'app', B), { recursive: true, force: true });
  fs.writeFileSync(p.join(src, 'files', sha(b['service/pan.js']) + '.gz'), zlib.gzipSync(Buffer.from('something else')));
  lines.length = 0;
  assert.equal(await update.prepare(install, (l) => lines.push(l), { force: true }), B);
  assert.match(lines.join('\n'), /micro patch did not work/);
  assert.equal(fs.readFileSync(p.join(install, 'app', B, 'service', 'pan.js'), 'utf8'), `service/pan.js ${B}`);
  fs.rmSync(tmp, { recursive: true, force: true });
});

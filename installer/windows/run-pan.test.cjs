// node --test installer/windows/run-pan.test.cjs
// run-pan.sh (pan-update.cjs runScript, Linux under systemd, Dec 12): starts the version install.json
// names, and after three starts of a version that never passed its trial puts the previous one back.
// Fake versions: each version's "node" says which version started, or runs the real Node for the
// way back. Needs a POSIX sh (Git's on Windows).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const p = require('path');
const { spawnSync } = require('child_process');
const u = require('./pan-update.cjs');

const sh = spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';
const realNode = process.execPath.replace(/\\/g, '/');

function install(config) {
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'runpan-'));
  for (const v of ['2026.12.01.0000-aaa', '2026.12.12.0000-bbb']) {
    const bin = p.join(dir, 'app', v, 'node', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(p.join(dir, 'app', v, 'launcher'), { recursive: true });
    for (const f of ['pan-update.cjs', 'update-plan.cjs']) fs.copyFileSync(p.join(__dirname, f), p.join(dir, 'app', v, 'launcher', f));
    fs.writeFileSync(p.join(bin, 'node'), `#!/bin/sh\ncase "$1" in *pan-launcher.cjs) echo "started ${v}";; *) exec "${realNode}" "$@";; esac\n`);
    fs.chmodSync(p.join(bin, 'node'), 0o755);
  }
  fs.writeFileSync(p.join(dir, 'install.json'), JSON.stringify(config, null, 2));
  fs.writeFileSync(p.join(dir, 'run-pan.sh'), u.runScript());
  fs.chmodSync(p.join(dir, 'run-pan.sh'), 0o755);
  return dir;
}
const run = (dir) => spawnSync('sh', [p.join(dir, 'run-pan.sh').replace(/\\/g, '/')], { encoding: 'utf8' }).stdout.trim();

test('starts the version install.json names', { skip: !sh && 'no sh here' }, () => {
  const dir = install({ version: '2026.12.12.0000-bbb', previous: '2026.12.01.0000-aaa' });
  assert.equal(run(dir), 'started 2026.12.12.0000-bbb');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a trial that never gets going goes back to the previous version on the fourth start', { skip: !sh && 'no sh here' }, () => {
  const dir = install({ version: '2026.12.12.0000-bbb', previous: '2026.12.01.0000-aaa', trial: { version: '2026.12.12.0000-bbb', at: 'x' } });
  for (let i = 0; i < 3; i++) assert.equal(run(dir), 'started 2026.12.12.0000-bbb');
  assert.equal(run(dir), 'started 2026.12.01.0000-aaa');
  const c = JSON.parse(fs.readFileSync(p.join(dir, 'install.json'), 'utf8'));
  assert.equal(c.version, '2026.12.01.0000-aaa');
  assert.equal(c.trial, undefined);
  assert.deepEqual(c.bad_versions, ['2026.12.12.0000-bbb']);
  assert.match(c.last_update.why, /started 4 times/);
  assert.equal(fs.existsSync(p.join(dir, '.trial-starts')), false);
  assert.equal(run(dir), 'started 2026.12.01.0000-aaa');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a passed trial clears the start count', { skip: !sh && 'no sh here' }, () => {
  const dir = install({ version: '2026.12.12.0000-bbb', previous: '2026.12.01.0000-aaa', trial: { version: '2026.12.12.0000-bbb', at: 'x' } });
  run(dir); run(dir);
  fs.writeFileSync(p.join(dir, 'install.json'), JSON.stringify({ version: '2026.12.12.0000-bbb', previous: '2026.12.01.0000-aaa' }, null, 2));
  assert.equal(run(dir), 'started 2026.12.12.0000-bbb');
  assert.equal(fs.existsSync(p.join(dir, '.trial-starts')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('under systemd the switch writes the trial and asks to be started again', async () => {
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'runpan-'));
  fs.writeFileSync(p.join(dir, 'install.json'), JSON.stringify({ version: '2026.12.01.0000-aaa' }, null, 2));
  const said = [];
  let stopped = 0, released = 0;
  const r = await u.switchTo(dir, '2026.12.12.0000-bbb', { systemd: true, stopOwn: async () => { stopped++; }, startOwn: () => {}, releasePid: () => { released++; }, takePid: () => {}, log: (l) => said.push(l) });
  assert.equal(r, 'restart');
  assert.equal(stopped, 1); assert.equal(released, 1);
  const c = JSON.parse(fs.readFileSync(p.join(dir, 'install.json'), 'utf8'));
  assert.equal(c.version, '2026.12.12.0000-bbb');
  assert.equal(c.previous, '2026.12.01.0000-aaa');
  assert.equal(fs.readFileSync(p.join(dir, 'run-pan.sh'), 'utf8'), u.runScript());
  assert.match(u.unitText('/opt/pan'), /ExecStart="\/opt\/pan\/run-pan.sh"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

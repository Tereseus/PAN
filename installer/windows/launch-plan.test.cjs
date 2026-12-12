// node --test installer/windows/launch-plan.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { launchPlan, restartDelayMs } = require('./launch-plan.cjs');

const config = { installDir: 'C:\\Users\\sam\\AppData\\Local\\PAN', version: '2026.11.19-abc1234' };

test('everything runs from the version folder, data stays beside it', () => {
  const p = launchPlan(config, 'SAMS-PC', {});
  assert.equal(p.dataDir, 'C:\\Users\\sam\\AppData\\Local\\PAN\\data');
  assert.equal(p.pan.exe, 'C:\\Users\\sam\\AppData\\Local\\PAN\\app\\2026.11.19-abc1234\\node\\node.exe');
  assert.deepEqual(p.pan.args, ['C:\\Users\\sam\\AppData\\Local\\PAN\\app\\2026.11.19-abc1234\\service\\pan.js', 'start']);
  assert.equal(p.link.exe, 'C:\\Users\\sam\\AppData\\Local\\PAN\\app\\2026.11.19-abc1234\\pan-link\\pan-link.exe');
  assert.equal(p.pan.env.PAN_DATA_DIR, p.dataDir);
  assert.equal(p.pairUrl, 'http://127.0.0.1:7777/pair/');
});

test('an installed PAN never opens its ports to the network', () => {
  const p = launchPlan(config, 'SAMS-PC', { PAN_HOST: '0.0.0.0', PAN_DEV: '1', PATH: 'x' });
  assert.equal('PAN_HOST' in p.pan.env, false);
  assert.equal('PAN_DEV' in p.pan.env, false);
  assert.equal(p.pan.env.PATH, 'x');
  assert.ok(p.link.args.includes('http://127.0.0.1:7777'));
});

test('pan-link points at the same PAN port and the admin port PAN is told about', () => {
  const p = launchPlan({ ...config, port: 27877, carrierPort: 27860, craftPortBase: 27800, linkPort: 42720, linkAdmin: '127.0.0.1:27792' }, 'BOX', {});
  assert.equal(p.pan.env.PAN_PORT, '27877');
  assert.equal(p.pan.env.PAN_CARRIER_INTERNAL_PORT, '27860');
  assert.equal(p.pan.env.PAN_CRAFT_PORT_BASE, '27800');
  assert.equal(p.pan.env.PAN_LINK_ADMIN, 'http://127.0.0.1:27792');
  const a = p.link.args;
  assert.equal(a[a.indexOf('--port') + 1], '42720');
  assert.equal(a[a.indexOf('--backend') + 1], 'http://127.0.0.1:27877');
  assert.equal(a[a.indexOf('--admin') + 1], '127.0.0.1:27792');
  // The router opens pan-link's port by itself (the owner, Dec 7 2026); it needs no --bind.
  assert.ok(a.includes('--open-router-port'));
  assert.ok(!a.includes('--bind'));
  assert.equal(a[a.indexOf('--name') + 1], 'BOX');
  assert.equal(p.healthUrl, 'http://127.0.0.1:27877/health');
});

test('a broken install.json is refused, not guessed at', () => {
  assert.throws(() => launchPlan({}, 'X', {}), /installDir/);
  assert.throws(() => launchPlan({ installDir: 'C:\\P' }, 'X', {}), /version/);
  assert.throws(() => launchPlan({ ...config, port: 'abc' }, 'X', {}), /not a port/);
  assert.throws(() => launchPlan({ ...config, linkPort: 70000 }, 'X', {}), /not a port/);
});

test('PAN stops on a clean exit, pan-link always comes back', () => {
  const p = launchPlan(config, 'X', {});
  assert.equal(p.pan.restartOnCleanExit, false);
  assert.equal(p.link.restartOnCleanExit, true);
});

test('a program that keeps dying is started again more slowly', () => {
  assert.equal(restartDelayMs(0), 5000);
  assert.equal(restartDelayMs(1), 10000);
  assert.equal(restartDelayMs(3), 40000);
  assert.equal(restartDelayMs(50), 300000);
});

test('Ollama is started only when voice was installed, and only if nothing answers already', () => {
  assert.equal(launchPlan(config, 'X', {}).ollama, null);
  const o = launchPlan({ ...config, ollama: 'C:\\Users\\sam\\AppData\\Local\\Programs\\Ollama\\ollama.exe' }, 'X', { PATH: 'x' }).ollama;
  assert.equal(o.exe, 'C:\\Users\\sam\\AppData\\Local\\Programs\\Ollama\\ollama.exe');
  assert.deepEqual(o.args, ['serve']);
  assert.equal(o.onlyIfDown, 'http://127.0.0.1:11434/api/version');
  assert.equal(o.restartOnCleanExit, true);
  assert.equal(o.log, 'C:\\Users\\sam\\AppData\\Local\\PAN\\data\\ollama.log');
});

test('test mode comes from install.json only', () => {
  assert.equal(launchPlan({ ...config, dev: true }, 'X', {}).pan.env.PAN_DEV, '1');
  assert.equal('PAN_DEV' in launchPlan({ ...config, dev: 'yes' }, 'X', {}).pan.env, false);
  assert.equal('PAN_HOST' in launchPlan({ ...config, dev: true }, 'X', { PAN_HOST: '0.0.0.0' }).pan.env, false);
});

test('on Linux the same plan uses the Linux layout of the bundle', () => {
  const linux = { installDir: '/home/sam/.local/share/pan', version: '2026.11.19-abc', ollama: '/usr/local/bin/ollama' };
  const p = launchPlan(linux, 'box', { PAN_HOST: '0.0.0.0' }, 'linux');
  assert.equal(p.pan.exe, '/home/sam/.local/share/pan/app/2026.11.19-abc/node/bin/node');
  assert.deepEqual(p.pan.args, ['/home/sam/.local/share/pan/app/2026.11.19-abc/service/pan.js', 'start']);
  assert.equal(p.link.exe, '/home/sam/.local/share/pan/app/2026.11.19-abc/pan-link/pan-link');
  assert.equal(p.pan.env.PAN_DATA_DIR, '/home/sam/.local/share/pan/data');
  assert.equal(p.ollama.cwd, '/usr/local/bin');
  assert.equal('PAN_HOST' in p.pan.env, false);
});

test('Ollama is told where its models are when PAN Setup chose the folder', () => {
  const linux = { installDir: '/home/sam/pan', version: '1', ollama: '/home/sam/pan/ollama/bin/ollama', ollamaModels: '/home/sam/pan/ollama-models' };
  assert.equal(launchPlan(linux, 'box', { HOME: '/home/sam' }, 'linux').ollama.env.OLLAMA_MODELS, '/home/sam/pan/ollama-models');
  assert.equal('OLLAMA_MODELS' in launchPlan({ ...linux, ollamaModels: undefined }, 'box', {}, 'linux').ollama.env, false);
});

test('the job queue runs only when Setup gave the install a Python (board 1355)', () => {
  const W = require('path').win32;
  const dir = W.join('C:', 'Users', 'sam', 'AppData', 'Local', 'PAN');
  const base = { installDir: dir, version: 'v1' };
  assert.equal(launchPlan(base, 'pc', {}, 'win32').pool, null);
  const p = launchPlan({ ...base, python: W.join(dir, 'python', 'python.exe') }, 'pc', {}, 'win32');
  assert.deepEqual(p.pool.args, [W.join(dir, 'app', 'v1', 'service', 'pool', 'pool_service.py')]);
  assert.equal(p.pool.env.POOL_ROOT, W.join(dir, 'data', 'pool'));
  const l = launchPlan({ installDir: '/home/sam/.local/share/pan', version: 'v1', python: '/home/sam/.local/share/pan/python/bin/python3' }, 'pc', {}, 'linux');
  assert.equal(l.pool.args[0], '/home/sam/.local/share/pan/app/v1/service/pool/pool_service.py');
});

test('the letter box is shut in, and pan-link sends friends there (board 1398)', () => {
  const p = launchPlan(config, 'SAMS-PC', { SystemRoot: 'C:\\Windows', SECRET_THING: 'x' });
  assert.ok(p.letterbox.args.includes('--permission'));
  assert.ok(p.letterbox.args.includes('--allow-fs-write=C:\\Users\\sam\\AppData\\Local\\PAN\\data\\letters'));
  assert.ok(!p.letterbox.args.some((a) => a.startsWith('--allow-child-process') || a.startsWith('--allow-addons') || a.startsWith('--allow-worker')));
  assert.equal(p.letterbox.env.SECRET_THING, undefined);
  assert.deepEqual(p.link.args.slice(-4), ['--letter-box', 'http://127.0.0.1:7812', '--letter-secret-file', 'C:\\Users\\sam\\AppData\\Local\\PAN\\data\\letters\\.secret']);
  assert.deepEqual(p.friends.args, ['friends', '--data', 'C:\\Users\\sam\\AppData\\Local\\PAN\\data\\friends']);
  assert.equal(p.pan.env.PAN_FRIENDS_DIR, 'C:\\Users\\sam\\AppData\\Local\\PAN\\data\\friends');
});

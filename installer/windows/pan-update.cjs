// PAN updating itself on an installed computer (LAUNCH-READINESS step 3, board 1399). Used by
// pan-launcher.cjs. Decisions are in update-plan.cjs; this file fetches, checks, unpacks and switches.
//
//   1. Every few hours: read release.json and release.json.sig from install.json's update_source (an
//      http(s) address or a folder, the same place PAN Setup took it from). Only a release signed by
//      the release key in install.json, newer than this one and not failed here before, is taken.
//   2. Download the zip into <install>\updates (goes on after a dropped link), check its SHA-256,
//      unpack it beside the running one into <install>\app\<new version>.
//   3. In the quiet hours (03:00 to 05:00 by default): the running launcher stops PAN, writes
//      install.json for a trial of the new version and starts the new version's launcher. It waits.
//   4. The new launcher starts everything and watches PAN's health. Healthy for a minute: the trial
//      passed, the start at sign in points at the new version, versions older than the previous one go.
//   5. Not healthy within 6 minutes, or the new launcher dies: the old launcher ends it, puts
//      install.json back, marks the version bad (never tried again here) and starts the old PAN again.
//
// Nothing here runs as admin and nothing leaves the install folder, except the one start line at sign
// in (HKCU Run, this user's own).
//
// Linux under systemd (Dec 12): the unit runs <install>/run-pan.sh, which starts the version
// install.json names. systemd ends everything in the unit when its first program leaves, so the
// old launcher cannot start the new one beside itself: it stops its programs, writes the trial and
// leaves with code 75, and systemd starts run-pan.sh again, now on the new version. A trial that
// fails writes the way back itself before it leaves; a new version that dies before it can watch
// its own trial is put back by run-pan.sh after three starts. Linux without systemd (start.sh)
// switches the Windows way.

const fs = require('fs');
const p = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const plan = require('./update-plan.cjs');

const WINDOWS = process.platform === 'win32';
// systemd sets INVOCATION_ID for the programs of a unit.
const SYSTEMD = !WINDOWS && !!process.env.INVOCATION_ID;
const SWITCH_EXIT = 75;
const TRIAL_MS = 6 * 60_000;
const HEALTHY_FOR_MS = 60_000;

function readConfig(installDir) {
  return JSON.parse(fs.readFileSync(p.join(installDir, 'install.json'), 'utf8').replace(/^\uFEFF/, ''));
}

/** install.json written whole through a temporary file, so a crash never leaves half of it. */
function writeConfig(installDir, config) {
  const f = p.join(installDir, 'install.json');
  fs.writeFileSync(f + '.new', JSON.stringify(config, null, 2));
  fs.renameSync(f + '.new', f);
}

async function readFrom(source, name, { binary = false } = {}) {
  if (/^https?:\/\//i.test(source)) {
    const r = await fetch(source.replace(/\/+$/, '') + '/' + name, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return binary ? Buffer.from(await r.arrayBuffer()) : Buffer.from(await r.text());
  }
  return fs.readFileSync(p.join(source, name));
}

function sha256File(f) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(f, 'r');
  const buf = Buffer.alloc(1 << 20);
  let n;
  try { while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** The zip into <install>\updates\<file>, going on from a part already there. */
async function download(source, release, dir, log) {
  fs.mkdirSync(dir, { recursive: true });
  const dest = p.join(dir, release.file);
  if (fs.existsSync(dest) && sha256File(dest).toLowerCase() === release.sha256.toLowerCase()) return dest;
  const part = dest + '.part';
  if (!/^https?:\/\//i.test(source)) {
    fs.copyFileSync(p.join(source, release.file), part);
  } else {
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    for (let tries = 0; tries < 20 && (!release.size || have < release.size); tries++) {
      try {
        const r = await fetch(source.replace(/\/+$/, '') + '/' + release.file, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: AbortSignal.timeout(30 * 60_000) });
        if (r.status === 200 && have) { have = 0; fs.rmSync(part, { force: true }); }   // no ranges: from the start
        if (!r.ok) throw new Error(String(r.status));
        const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
        for await (const chunk of r.body) { out.write(chunk); have += chunk.length; }
        await new Promise((res) => out.end(res));
      } catch (e) { log(`update: download broke at ${have} bytes (${e.message}), going on`); await new Promise((res) => setTimeout(res, 15_000)); }
      have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    }
  }
  if (sha256File(part).toLowerCase() !== release.sha256.toLowerCase()) { fs.rmSync(part, { force: true }); throw new Error('the download does not match what was published; thrown away'); }
  fs.renameSync(part, dest);
  return dest;
}

/** Unpacked beside the running version: <install>\app\<version>. Checked for the parts that must be there. */
function unpack(installDir, version, zip) {
  const target = p.join(installDir, 'app', version);
  const must = WINDOWS
    ? ['node/node.exe', 'launcher/pan-launcher.cjs', 'service/pan.js', 'pan-link/pan-link.exe', 'VERSION.json']
    : ['node/bin/node', 'launcher/pan-launcher.cjs', 'service/pan.js', 'pan-link/pan-link', 'VERSION.json'];
  if (must.every((m) => fs.existsSync(p.join(target, m)))) return target;
  const tmp = p.join(installDir, 'app', `.${version}.new`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tar = WINDOWS ? p.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xf', zip, '-C', tmp], { windowsHide: true, timeout: 20 * 60_000 });
  if (r.status !== 0) throw new Error(`unpacking failed (tar ${r.status})`);
  fs.renameSync(p.join(tmp, 'app'), target);
  fs.rmSync(tmp, { recursive: true, force: true });
  const missing = must.filter((m) => !fs.existsSync(p.join(target, m)));
  if (missing.length) throw new Error(`missing after unpacking: ${missing.join(', ')}`);
  return target;
}

/** A running version's file list: its MANIFEST.json, else worked out from its files. */
function manifestOf(dir) {
  try { return JSON.parse(fs.readFileSync(p.join(dir, 'MANIFEST.json'), 'utf8')).files || {}; } catch {}
  const files = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = p.join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (e.isFile()) files[p.relative(dir, f).split(p.sep).join('/')] = [sha256File(f), fs.statSync(f).size];
  } };
  try { walk(dir); } catch {}
  return files;
}

const PATCH_MAX_SHARE = 0.6;   // more than this much new: the whole zip is simpler

/**
 * Micro patch (board 1399): the new version is put together beside the running one from the files the
 * running one has and, for the rest, <source>/files/<sha256>.gz, each checked against the signed
 * manifest. Returns the new folder, or null when the whole zip is the better way.
 */
async function patchInto(installDir, source, release, current, log) {
  const bytes = await readFrom(source, release.manifest);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== String(release.manifest_sha256).toLowerCase()) throw new Error('the manifest does not match what was published');
  const want = JSON.parse(bytes.toString('utf8')).files || {};
  const curDir = p.join(installDir, 'app', current);
  const have = new Map(Object.entries(manifestOf(curDir)).map(([rel, [h]]) => [h, rel]));
  const paths = Object.keys(want);
  if (!paths.length || paths.some((rel) => rel.startsWith('/') || rel.split('/').includes('..') || /^[a-z]:/i.test(rel))) throw new Error('the manifest names odd paths');
  const total = paths.reduce((a, r) => a + want[r][1], 0);
  const fresh = paths.filter((r) => !have.has(want[r][0]));
  const freshBytes = fresh.reduce((a, r) => a + want[r][1], 0);
  if (freshBytes > total * PATCH_MAX_SHARE) return null;
  const target = p.join(installDir, 'app', release.version);
  const tmp = p.join(installDir, 'app', `.${release.version}.new`);
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const rel of paths) {
    const [h] = want[rel];
    const dest = p.join(tmp, ...rel.split('/'));
    fs.mkdirSync(p.dirname(dest), { recursive: true });
    if (have.has(h)) fs.copyFileSync(p.join(curDir, ...have.get(h).split('/')), dest);
    else fs.writeFileSync(dest, zlib.gunzipSync(await readFrom(source, `files/${h}.gz`, { binary: true })));
    if (sha256File(dest) !== h) throw new Error(`${rel} does not match the manifest`);
  }
  fs.writeFileSync(p.join(tmp, 'MANIFEST.json'), bytes);
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(tmp, target);
  log(`update: ${release.version} put together from ${paths.length - fresh.length} files it had and ${fresh.length} new (${Math.round(freshBytes / 1024)} KB of ${Math.round(total / 1048576)} MB)`);
  return target;
}

/**
 * Looks for a newer release and gets it ready. Returns the version ready to switch to, or null.
 * force: skip the quiet hours (an "update now" from the person).
 */
async function prepare(installDir, log, { force = false } = {}) {
  const config = readConfig(installDir);
  const source = config.update_source;
  if (!source || !config.release_key) return null;
  const bytes = await readFrom(source, 'release.json');
  const sig = String(await readFrom(source, 'release.json.sig'));
  const signed = plan.signedByUs(bytes, sig, config.release_key);
  let release = null;
  try { release = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch {}
  // Downloading may start any time; only the switch waits for the quiet hours.
  const d = plan.decide({ release, signed, config, force: true });
  if (!d.take) { if (d.why !== 'nothing newer') log(`update: not taken (${d.why})`); return null; }
  log(`update: ${release.version} is out, getting it`);
  let patched = null;
  if (release.manifest && release.manifest_sha256) {
    try { patched = await patchInto(installDir, source, release, config.version, log); }
    catch (e) { log(`update: the micro patch did not work (${e.message}); the whole release instead`); }
  }
  if (!patched) unpack(installDir, release.version, await download(source, release, p.join(installDir, 'updates'), log));
  log(`update: ${release.version} unpacked beside ${config.version}`);
  const now = plan.decide({ release, signed, config, force });
  if (!now.take) { log(`update: ${release.version} ready, ${now.why}`); return null; }
  return release.version;
}

function launcherOf(installDir, version) {
  const dir = p.join(installDir, 'app', version);
  return { node: p.join(dir, 'node', WINDOWS ? 'node.exe' : p.join('bin', 'node')), script: p.join(dir, 'launcher', 'pan-launcher.cjs') };
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function killTree(pid) {
  try {
    if (WINDOWS) spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true });
    else process.kill(-pid, 'SIGTERM');
  } catch {}
}

/**
 * The running (old) launcher hands over to `version` and watches the trial. stopOwn() stops this
 * launcher's programs and resolves when they are gone; startOwn() starts them again (rollback).
 * Resolves 'passed' (this launcher should exit) or 'rolled back'.
 */
async function switchTo(installDir, version, { stopOwn, startOwn, releasePid, takePid, log, systemd = SYSTEMD }) {
  const before = readConfig(installDir);
  log(`update: switching ${before.version} -> ${version}`);
  if (systemd) {
    // The unit must start run-pan.sh (an install from before Dec 12 names one version): fixed first.
    if (!pointUnit(installDir, before, log)) { log('update: the systemd unit could not be pointed at run-pan.sh; not switching'); return 'not now'; }
    await stopOwn();
    writeConfig(installDir, plan.trialConfig(before, version));
    releasePid();
    log(`update: leaving with code ${SWITCH_EXIT} so systemd starts ${version}`);
    return 'restart';
  }
  await stopOwn();
  writeConfig(installDir, plan.trialConfig(before, version));
  releasePid();
  const { node, script } = launcherOf(installDir, version);
  const child = spawn(node, [script, installDir], { windowsHide: true, detached: true, stdio: 'ignore' });
  child.unref();
  const started = Date.now();
  while (Date.now() - started < TRIAL_MS + 2 * 60_000) {
    await new Promise((res) => setTimeout(res, 10_000));
    let c; try { c = readConfig(installDir); } catch { continue; }
    if (!c.trial && c.version === version) { log(`update: ${version} passed its trial`); return 'passed'; }
    if (!alive(child.pid)) break;
  }
  log(`update: ${version} did not come up healthy; going back to ${before.version}`);
  killTree(child.pid);
  await new Promise((res) => setTimeout(res, 3000));
  writeConfig(installDir, plan.rollbackConfig(readConfig(installDir), 'not healthy within the trial'));
  takePid();
  startOwn();
  return 'rolled back';
}

/** The new launcher's half of a trial: healthy for a minute within 6 minutes, or leave. */
async function watchTrial(installDir, healthUrl, log, { onPassed = () => {} } = {}) {
  const config = readConfig(installDir);
  if (!config.trial || config.trial.version !== config.version) return;
  const started = Date.now();
  let healthySince = 0;
  while (Date.now() - started < TRIAL_MS) {
    await new Promise((res) => setTimeout(res, 5000));
    let ok = false;
    try { ok = (await fetch(healthUrl, { signal: AbortSignal.timeout(3000) })).ok; } catch {}
    if (!ok) { healthySince = 0; continue; }
    if (!healthySince) healthySince = Date.now();
    if (Date.now() - healthySince >= HEALTHY_FOR_MS) {
      const c = readConfig(installDir);
      writeConfig(installDir, plan.passedConfig(c));
      pointStartAt(installDir, c, log);
      tidy(installDir, readConfig(installDir), log);
      onPassed();
      return;
    }
  }
  log(`update: trial of ${config.version} failed (not healthy); leaving so the old version comes back`);
  // Under systemd no old launcher is waiting: the way back is written here, and run-pan.sh starts it.
  if (SYSTEMD) writeConfig(installDir, plan.rollbackConfig(readConfig(installDir), 'not healthy within the trial'));
  process.exit(3);
}

/** The start at sign in names the running version's Node and launcher (HKCU Run, as Setup wrote it). */
function pointStartAt(installDir, config, log) {
  if (!WINDOWS || !config.autostart || !config.tag) return;
  const { node, script } = launcherOf(installDir, config.version);
  const conhost = p.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
  const line = `"${conhost}" --headless "${node}" "${script}" "${installDir}"`;
  const r = spawnSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', config.tag, '/t', 'REG_SZ', '/d', line, '/f'], { windowsHide: true });
  log(r.status === 0 ? 'update: the start at sign in now names this version' : `update: could not change the start at sign in (reg ${r.status})`);
}

/**
 * Pure: run-pan.sh, what the systemd unit runs. It starts the version install.json names (as
 * writeConfig writes it: two spaces, one key a line). On a trial it counts its starts; past three
 * the new version never got as far as watching its own trial, so the previous version's
 * pan-update.cjs writes the way back and the previous version starts.
 */
function runScript() {
  return `#!/bin/sh
# What the systemd unit runs (pan-update.cjs wrote this): starts the version install.json names.
D="$(cd "$(dirname "$0")" && pwd)"
J="$D/install.json"
field() { sed -n 's/^  "'"$1"'": "\\([^"]*\\)",\\{0,1\\}$/\\1/p' "$J" | head -n 1; }
v="$(field version)"; prev="$(field previous)"
if grep -q '^  "trial": {' "$J"; then
  n=$(( $(cat "$D/.trial-starts" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$D/.trial-starts"
  if [ "$n" -gt 3 ] && [ -n "$prev" ] && [ -x "$D/app/$prev/node/bin/node" ]; then
    "$D/app/$prev/node/bin/node" "$D/app/$prev/launcher/pan-update.cjs" --rollback "$D" "started $n times without passing its trial"
    v="$(field version)"; rm -f "$D/.trial-starts"
  fi
else
  rm -f "$D/.trial-starts"
fi
exec "$D/app/$v/node/bin/node" "$D/app/$v/launcher/pan-launcher.cjs" "$D"
`;
}

/** Pure: the systemd user unit that runs run-pan.sh. */
function unitText(installDir, pathEnv = process.env.PATH || '/usr/bin:/bin') {
  return `[Unit]
Description=PAN (${installDir})
After=network-online.target

[Service]
ExecStart="${installDir}/run-pan.sh"
Environment="PATH=${pathEnv}"
Restart=on-failure
RestartSec=5
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

/** run-pan.sh written, and the unit (config.unit) made to run it. True when both are so. */
function pointUnit(installDir, config, log) {
  try {
    const script = p.join(installDir, 'run-pan.sh');
    if (!fs.existsSync(script) || fs.readFileSync(script, 'utf8') !== runScript()) { fs.writeFileSync(script, runScript()); fs.chmodSync(script, 0o755); }
    if (!config.unit) return true;
    const unitFile = p.join(process.env.XDG_CONFIG_HOME || p.join(require('os').homedir(), '.config'), 'systemd', 'user', config.unit);
    const want = unitText(installDir);
    let have = ''; try { have = fs.readFileSync(unitFile, 'utf8'); } catch {}
    if (have.includes(`ExecStart="${installDir}/run-pan.sh"`)) return true;
    fs.mkdirSync(p.dirname(unitFile), { recursive: true });
    fs.writeFileSync(unitFile, want);
    const r = spawnSync('systemctl', ['--user', 'daemon-reload'], { windowsHide: true });
    log(r.status === 0 ? 'update: the systemd unit now runs run-pan.sh' : `update: systemctl daemon-reload failed (${r.status})`);
    return r.status === 0;
  } catch (e) { log(`update: run-pan.sh: ${e.message}`); return false; }
}

/** Versions older than the previous one, and their downloads, are removed. */
function tidy(installDir, config, log) {
  const appDir = p.join(installDir, 'app');
  let dirs = [];
  try { dirs = fs.readdirSync(appDir); } catch {}
  for (const d of plan.oldVersions(dirs, config)) {
    try { fs.rmSync(p.join(appDir, d), { recursive: true, force: true }); log(`update: removed old version ${d}`); } catch {}
  }
  const up = p.join(installDir, 'updates');
  try { for (const f of fs.readdirSync(up)) if (!f.includes(config.version)) fs.rmSync(p.join(up, f), { force: true }); } catch {}
}

module.exports = { patchInto, manifestOf, prepare, switchTo, watchTrial, readConfig, writeConfig, unpack, download, sha256File, pointStartAt, tidy,
  runScript, unitText, pointUnit, SWITCH_EXIT };

// run-pan.sh's way back: node pan-update.cjs --rollback <install> <why>
if (require.main === module && process.argv[2] === '--rollback' && process.argv[3]) {
  const dir = process.argv[3];
  writeConfig(dir, plan.rollbackConfig(readConfig(dir), process.argv[4] || 'did not start'));
}

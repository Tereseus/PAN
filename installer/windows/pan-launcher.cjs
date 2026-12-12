// PAN's launcher on an installed computer. Started at logon (and by PAN Setup) as
//     conhost.exe --headless <node.exe> pan-launcher.cjs <install folder>     (Windows)
//     a systemd user unit running <node> pan-launcher.cjs <install folder>    (Linux)
// so nothing shows on screen. It keeps pan-link and PAN running and writes what it does to
// <data>\launcher.log. What it starts is decided in launch-plan.cjs.
//
// One launcher per install folder: a second one sees the first one's pid file and leaves.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchPlan, restartDelayMs } = require('./launch-plan.cjs');

const installDir = process.argv[2];
if (!installDir) {
  console.error('usage: pan-launcher.cjs <install folder>');
  process.exit(2);
}

const config = JSON.parse(fs.readFileSync(path.join(installDir, 'install.json'), 'utf8').replace(/^﻿/, ''));
const plan = launchPlan(config, os.hostname(), process.env, process.platform);
fs.mkdirSync(plan.dataDir, { recursive: true });

const logPath = path.join(plan.dataDir, 'launcher.log');
function log(line) {
  try { fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`); } catch {}
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const pidPath = path.join(plan.dataDir, 'launcher.pid');
try {
  const other = parseInt(fs.readFileSync(pidPath, 'utf8'), 10);
  if (other && other !== process.pid && alive(other)) {
    log(`another launcher is running (pid ${other}), leaving`);
    process.exit(0);
  }
} catch {}
fs.writeFileSync(pidPath, String(process.pid));

const WINDOWS = process.platform === 'win32';
let stopping = false;
const children = new Map();

async function answers(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch { return false; }
}

async function start(prog, quickDeaths = 0) {
  if (stopping) return;
  // A program someone else already runs (onlyIfDown) is left alone, and looked at again
  // later in case it goes away.
  if (prog.onlyIfDown && await answers(prog.onlyIfDown)) {
    if (!prog.seenUp) log(`${prog.name}: already running here, not starting another`);
    prog.seenUp = true;
    setTimeout(() => start(prog, 0), 60000);
    return;
  }
  prog.seenUp = false;
  const out = fs.openSync(prog.log, 'a');
  const startedAt = Date.now();
  let child;
  try {
    child = spawn(prog.exe, prog.args, {
      cwd: prog.cwd, env: prog.env, windowsHide: true, stdio: ['ignore', out, out],
      // On Linux each program leads its own process group, so stopping it takes its
      // children with it (PAN starts a Carrier, which starts a Craft).
      detached: !WINDOWS,
    });
  } catch (e) {
    log(`${prog.name}: could not start: ${e.message}`);
    fs.closeSync(out);
    setTimeout(() => start(prog, quickDeaths + 1), restartDelayMs(quickDeaths + 1));
    return;
  }
  fs.closeSync(out);
  children.set(prog.name, child);
  log(`${prog.name}: started, pid ${child.pid}`);
  child.on('error', (e) => log(`${prog.name}: ${e.message}`));
  child.on('exit', (code) => {
    children.delete(prog.name);
    if (stopping) return;
    const ranMs = Date.now() - startedAt;
    if (code === 0 && !prog.restartOnCleanExit) {
      log(`${prog.name}: stopped cleanly, not starting it again`);
      if (children.size === 0 || prog.name === 'PAN') shutdown(0);
      return;
    }
    const deaths = ranMs < 30000 ? quickDeaths + 1 : 0;
    const wait = restartDelayMs(deaths);
    log(`${prog.name}: left with code ${code} after ${Math.round(ranMs / 1000)} s, again in ${wait / 1000} s`);
    setTimeout(() => start(prog, deaths), wait);
  });
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  log('launcher stopping');
  for (const child of children.values()) {
    try {
      if (WINDOWS) spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
      else process.kill(-child.pid, 'SIGTERM');
    } catch {}
  }
  try { fs.unlinkSync(pidPath); } catch {}
  setTimeout(() => process.exit(code), 1500);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function startAll() {
  stopping = false;
  // The letter box's secret, which pan-link sends with each letter (board 1398): made once.
  try {
    fs.mkdirSync(plan.friends.args[2], { recursive: true });
    fs.mkdirSync(plan.letterbox.cwd, { recursive: true });
    const sec = path.join(plan.letterbox.cwd, '.secret');
    if (!fs.existsSync(sec)) fs.writeFileSync(sec, require('crypto').randomBytes(24).toString('base64url'), { mode: 0o600 });
  } catch (e) { log(`letter box: ${e.message}`); }
  start(plan.letterbox);
  start(plan.friends);
  if (plan.ollama) start(plan.ollama);
  if (plan.pool) start(plan.pool);
  start(plan.link);
  start(plan.pan);
}

/** Stops this launcher's programs and resolves when they are gone (an update switching over). */
function stopAll() {
  stopping = true;
  for (const child of children.values()) {
    try {
      if (WINDOWS) spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
      else process.kill(-child.pid, 'SIGTERM');
    } catch {}
  }
  return new Promise((res) => {
    const t0 = Date.now();
    const tick = () => (children.size === 0 || Date.now() - t0 > 20000 ? setTimeout(res, 2000) : setTimeout(tick, 500));
    tick();
  });
}

log(`launcher ${process.pid} for ${installDir}, version ${config.version}`);
startAll();

// Updating itself (pan-update.cjs, board 1399): a version on trial is watched here; otherwise a newer
// signed release is looked for 10 minutes after start and every 6 hours, or at once when
// <data>\update-now appears (PAN's "update now").
let update = null;
try { update = require('./pan-update.cjs'); } catch (e) { log(`update: not available (${e.message})`); }
if (update) {
  update.watchTrial(installDir, plan.healthUrl, log).catch((e) => log(`update: trial watch: ${e.message}`));
  let busy = false;
  const look = async (force = false) => {
    if (busy || stopping) return;
    busy = true;
    try {
      const v = await update.prepare(installDir, log, { force });
      if (v) {
        const r = await update.switchTo(installDir, v, {
          stopOwn: stopAll,
          startOwn: startAll,
          releasePid: () => { try { fs.unlinkSync(pidPath); } catch {} },
          takePid: () => fs.writeFileSync(pidPath, String(process.pid)),
          log,
        });
        if (r === 'passed') { log('launcher: the new version runs now, this one leaves'); process.exit(0); }
        // systemd starts run-pan.sh again, on the new version (pan-update.cjs, Linux).
        if (r === 'restart') process.exit(update.SWITCH_EXIT);
      }
    } catch (e) { log(`update: ${e.message}`); }
    busy = false;
  };
  setTimeout(() => look(), 10 * 60_000);
  setInterval(() => look(), 6 * 60 * 60_000);
  const nowFile = path.join(plan.dataDir, 'update-now');
  setInterval(() => { if (fs.existsSync(nowFile)) { try { fs.unlinkSync(nowFile); } catch {} look(true); } }, 30_000);
}

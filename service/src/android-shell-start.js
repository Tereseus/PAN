// Starting ΠAN's own shell on a phone from the hub (boards 1233, 1332). Android lets an app get the
// shell's rights only from adb; ΠAN has no adb client of its own yet, so the hub runs Google's adb
// (platform-tools, Apache 2.0) on the home network, the way a computer would over a cable:
//
//   first time: the person turns on Wireless debugging and taps "Pair device with pairing code";
//     the ΠAN app sees the pairing service appear, asks for the six digits in a notification, and
//     sends them here with its address and ports. The hub pairs once (adb keeps the pairing).
//   every time: the hub connects, grants ΠAN the secure settings permission (so after a phone
//     restart the app can switch Wireless debugging back on at home by itself), runs the one start
//     line, checks the server answers, and disconnects. The app then switches Wireless debugging
//     off again, so nothing else can connect.
//
// The hub builds the start line itself from the app's path and user id, both checked: the phone
// never sends a command. Pure parts tested in __tests__/android-shell-start.test.js.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { getDataDir } from './platform.js';

const APK = /^\/[A-Za-z0-9._/=+~-]+\.apk$/;
const PKG = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const IPV4 = /^(10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;   // a home network address only

/** The line that starts the server, the same as the app's shell/ShellStart.kt. Throws on a bad value. */
export function startLine(apk, uid) {
  if (!APK.test(String(apk || ''))) throw new Error('unexpected apk path');
  const u = Number(uid);
  if (!Number.isInteger(u) || u < 10000 || u > 19999) throw new Error('not an app uid');
  // An older server still running (a newer app brings a newer one, board 1395) is ended first; never this shell itself.
  return `for p in $(pgrep -f dev.pan.app.shell.ShellServer); do [ $p != $$ ] && kill $p; done; sleep 1; CLASSPATH=${apk} setsid app_process /system/bin dev.pan.app.shell.ShellServer ${u} </dev/null >/data/local/tmp/pan-shell.log 2>&1 &`;
}

/** The request from the app, checked. { ip, pairPort, code, connectPort, apk, uid, pkg } or { error }. */
export function checkStart(b = {}) {
  const ip = String(b.ip || '');
  if (!IPV4.test(ip) || ip.split('.').some((n) => +n > 255)) return { error: 'the phone must be on the home network (a 10., 172. or 192. address)' };
  const port = (v) => Number.isInteger(+v) && +v >= 1024 && +v <= 65535;
  if (!port(b.connect_port)) return { error: 'bad connect port' };
  const code = b.code == null || b.code === '' ? null : String(b.code).replace(/\s+/g, '');
  if (code != null && !/^\d{6}$/.test(code)) return { error: 'the pairing code is six digits' };
  if (code != null && !port(b.pair_port)) return { error: 'bad pairing port' };
  if (!PKG.test(String(b.pkg || ''))) return { error: 'bad package' };
  try { startLine(b.apk, b.uid); } catch (e) { return { error: e.message }; }
  return { ip, pairPort: code ? +b.pair_port : null, code, connectPort: +b.connect_port, apk: String(b.apk), uid: +b.uid, pkg: String(b.pkg) };
}

/** Where the hub's adb is: setting adb_path, the tools folder beside the data folder, or the PATH. */
export function adbPath(setting = '') {
  if (setting && existsSync(setting)) return setting;
  const mine = join(dirname(getDataDir()), 'tools', 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  return existsSync(mine) ? mine : 'adb';
}

function run(adb, args, ms = 20_000) {
  return new Promise((res) => {
    execFile(adb, args, { timeout: ms, windowsHide: true }, (err, stdout, stderr) => {
      res({ ok: !err, out: `${stdout || ''}${stderr || ''}`.trim().slice(0, 600) });
    });
  });
}

let busy = false;

/**
 * Pairs (when a code came), connects, grants, starts and checks. Never throws.
 * Returns { ok, steps: [...] } with each step's outcome in plain words, or { ok: false, error }.
 */
export async function startShell(req, { adb = adbPath(), exec = run, settleMs = 2500 } = {}) {
  const c = checkStart(req);
  if (c.error) return { ok: false, error: c.error };
  if (busy) return { ok: false, error: 'a start is already running' };
  busy = true;
  const steps = [];
  const target = `${c.ip}:${c.connectPort}`;
  try {
    if (c.code) {
      const p = await exec(adb, ['pair', `${c.ip}:${c.pairPort}`, c.code]);
      steps.push(`pair: ${p.out.split('\n')[0]}`);
      if (!/success/i.test(p.out)) return { ok: false, error: 'pairing did not work: the code may have changed or the pairing window closed', steps };
    }
    const k = await exec(adb, ['connect', target]);
    steps.push(`connect: ${k.out.split('\n')[0]}`);
    if (!/connected to/i.test(k.out)) return { ok: false, error: 'the hub could not connect to the phone (Wireless debugging off, or not paired with this hub yet)', steps };
    const g = await exec(adb, ['-s', target, 'shell', 'pm', 'grant', c.pkg, 'android.permission.WRITE_SECURE_SETTINGS']);
    steps.push(`grant: ${g.ok ? 'ok' : g.out.split('\n')[0]}`);
    const s = await exec(adb, ['-s', target, 'shell', startLine(c.apk, c.uid)]);
    steps.push(`start: ${s.ok ? 'ok' : s.out.split('\n')[0]}`);
    await new Promise((r) => setTimeout(r, settleMs));
    const log = await exec(adb, ['-s', target, 'shell', 'cat', '/data/local/tmp/pan-shell.log']);
    const up = /pan-shell \d+ up/.test(log.out) || /already running/.test(log.out);
    steps.push(`server: ${up ? 'up' : log.out.split('\n')[0] || 'no answer'}`);
    return up ? { ok: true, steps } : { ok: false, error: 'the shell server did not start', steps };
  } finally {
    await exec(adb, ['disconnect', target]).catch(() => {});
    busy = false;
  }
}

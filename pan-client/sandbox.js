// sandbox.js: runs one pool job inside a throwaway virtual machine (board 1355).
//
// The owner's hard line (Dec 9 2026): a job from someone else must never reach the computer it runs on.
//   - A full virtual machine (QEMU), made for this job and gone after it. Not WSL, not a container.
//   - No network card, no shared folder, no USB, no clipboard, no screen, no QEMU console.
//   - In: one read-only disk of bytes (a tar). Out: one disk of bytes (a tar).
//   - The output is hostile until proven otherwise: readTar below never unpacks to disk. It returns plain
//     files with plain names only, and throws the rest away. Nothing that came out is ever run.
//   - The boot files are checked against the fingerprints they were installed with before every run.
// If anything is missing or wrong it refuses. It never falls back to running the job on the computer.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MB = 1024 * 1024;
const LIMITS = { memMb: 1024, cpus: 2, seconds: 600, inMb: 256, outMb: 256, fileMb: 128, files: 500 };
const BOOT_EXTRA_S = 60;   // the machine's own start and stop, on top of the job's time

// ---------------------------------------------------------------- tar, written and read by hand

function tarHeader(name, size) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

/** files: { name: Buffer|string }, plain names only. */
function makeTar(files) {
  const parts = [];
  for (const [name, data] of Object.entries(files)) {
    if (!safeName(name)) throw new Error(`not a plain file name: ${name}`);
    const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    parts.push(tarHeader(name, b.length), b, Buffer.alloc((512 - (b.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const WINDOWS_NAMES = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\..*)?$/i;

/** A name that is only ever one ordinary file in one folder, on Windows or Linux. */
function safeName(name) {
  return /^[A-Za-z0-9_-][A-Za-z0-9._ -]{0,99}$/.test(name)
    && !name.includes('..') && !/[. ]$/.test(name) && !WINDOWS_NAMES.test(name);
}

/**
 * Reads what a job wrote. Ordinary files in the top folder only: no folders, links, devices, long name
 * records, paths, or Windows device names. Returns { files: Map(name -> Buffer), dropped: [why] }.
 */
function readTar(buf, limits = LIMITS) {
  const files = new Map();
  const dropped = [];
  let at = 0;
  let total = 0;
  while (at + 512 <= buf.length) {
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    const stated = parseInt(h.toString('latin1', 148, 156).replace(/[\0 ]+$/g, '').trim(), 8);
    if (sum !== stated) { dropped.push('a damaged entry: stopped there'); break; }
    const text = (from, len) => { const s = h.toString('utf8', from, from + len); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); };
    const sizeText = text(124, 12).trim();
    if (!/^[0-7]{1,11}$/.test(sizeText)) { dropped.push('an entry with a strange size: stopped there'); break; }
    const size = parseInt(sizeText, 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = text(345, 155);
    const name = (prefix ? prefix + '/' : '') + text(0, 100);
    const start = at + 512;
    if (start + size > buf.length) { dropped.push('an entry that runs past the end: stopped there'); break; }
    at = start + Math.ceil(size / 512) * 512;
    if (type === '5' && (name === './' || name === '.')) continue;   // the top folder itself
    const plain = name.startsWith('./') ? name.slice(2) : name;
    if (type !== '0') { dropped.push(`not an ordinary file (${type}): ${JSON.stringify(plain).slice(0, 80)}`); continue; }
    if (!safeName(plain)) { dropped.push(`not a plain name: ${JSON.stringify(plain).slice(0, 80)}`); continue; }
    if (files.has(plain)) { dropped.push(`the same name twice: ${plain}`); continue; }
    if (size > limits.fileMb * MB) { dropped.push(`too big: ${plain}`); continue; }
    if (files.size >= limits.files || total + size > limits.outMb * MB) { dropped.push('too many files: stopped there'); break; }
    total += size;
    files.set(plain, Buffer.from(buf.subarray(start, start + size)));
  }
  return { files, dropped };
}

// ---------------------------------------------------------------- the machine

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Where the sandbox's parts are. home holds vmlinuz, initrd and sandbox.json (their fingerprints). */
function findSandbox(home, qemu) {
  const exe = qemu || (process.platform === 'win32' ? 'C:\\Program Files\\qemu\\qemu-system-x86_64.exe' : '/usr/bin/qemu-system-x86_64');
  const kernel = path.join(home, 'vmlinuz');
  const initrd = path.join(home, 'initrd');
  const list = path.join(home, 'sandbox.json');
  for (const f of [exe, kernel, initrd, list]) if (!fs.existsSync(f)) return { ok: false, why: `the sandbox is not installed (${path.basename(f)} is missing)` };
  let want;
  try { want = JSON.parse(fs.readFileSync(list, 'utf8')); } catch { return { ok: false, why: 'the sandbox list cannot be read' }; }
  if (sha256(kernel) !== want.kernel || sha256(initrd) !== want.initrd) return { ok: false, why: 'the sandbox files are not the ones that were installed' };
  return { ok: true, exe, kernel, initrd };
}

/** QEMU's whole command line. Kept in one place so a test can check that nothing in it opens a door. */
function qemuArgs({ kernel, initrd, inImg, outImg, serial, memMb, cpus, accel }) {
  return [
    '-machine', accel === 'kvm' ? 'q35,accel=kvm,usb=off,vmport=off' : 'q35,accel=whpx,kernel-irqchip=off,usb=off,vmport=off',
    '-m', String(memMb), '-smp', String(cpus),
    '-nodefaults', '-no-user-config', '-no-reboot',
    '-display', 'none', '-monitor', 'none', '-nic', 'none',
    '-kernel', kernel, '-initrd', initrd,
    '-append', 'console=ttyS0 quiet rdinit=/init panic=-1',
    '-drive', `file=${inImg},format=raw,if=virtio,readonly=on`,
    '-drive', `file=${outImg},format=raw,if=virtio`,
    '-serial', `file:${serial}`,
  ];
}

/**
 * Runs a job. files: { 'run.sh': ..., ... }, run.sh is what runs.
 * Returns { ok, rc, files: Map, dropped, seconds } or { ok: false, why }.
 */
async function runInSandbox({ home, qemu, files, limits = {} }) {
  const lim = { ...LIMITS, ...limits };
  if (!files || !files['run.sh']) return { ok: false, why: 'no job to run' };
  const box = findSandbox(home, qemu);
  if (!box.ok) return box;
  const tar = makeTar({ ...files, limit: String(Math.floor(lim.seconds)) });
  if (tar.length > lim.inMb * MB) return { ok: false, why: 'the job is too big' };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-sandbox-'));
  const inImg = path.join(dir, 'in.img');
  const outImg = path.join(dir, 'out.img');
  const serial = path.join(dir, 'serial.log');
  const t0 = Date.now();
  let child = null;
  try {
    fs.writeFileSync(inImg, tar);
    fs.writeFileSync(outImg, '');
    fs.truncateSync(outImg, lim.outMb * MB);
    const args = qemuArgs({ kernel: box.kernel, initrd: box.initrd, inImg, outImg, serial, memMb: lim.memMb, cpus: lim.cpus, accel: process.platform === 'win32' ? 'whpx' : 'kvm' });
    let stderr = '';
    const end = await new Promise((resolve) => {
      // Nothing of the computer's environment goes along, only what Windows needs to start a program.
      const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir } : { PATH: '/usr/bin:/bin' };
      child = spawn(box.exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env, cwd: dir });
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* it still runs */ }
      child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('time'); }, (lim.seconds + BOOT_EXTRA_S) * 1000);
      child.on('error', (e) => { clearTimeout(timer); resolve(e.message); });
      child.on('exit', () => { clearTimeout(timer); resolve('done'); });
    });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    let says = '';
    try { says = fs.readFileSync(serial, 'utf8'); } catch { /* it never started */ }
    if (end === 'time') return { ok: false, why: 'the job ran out of time', seconds };
    if (!/SANDBOX done rc \d+/.test(says)) return { ok: false, why: `the sandbox did not finish: ${end === 'done' ? stderr.trim().split('\n').pop() : end}`.slice(0, 300), seconds };
    const { files: out, dropped } = readTar(fs.readFileSync(outImg), lim);
    const rcText = out.has('rc') ? out.get('rc').toString('utf8').trim() : '';
    out.delete('rc');
    const rc = /^\d+$/.test(rcText) ? Number(rcText) : null;
    return { ok: rc === 0, rc, files: out, dropped, seconds, ...(rc === 0 ? {} : { why: rc === 124 || rc === 143 ? 'the job ran out of time' : `the job failed (${rcText || 'no result'})` }) };
  } finally {
    try { if (child && child.exitCode === null) child.kill('SIGKILL'); } catch { /* gone */ }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows lets go of it later */ }
  }
}

export { runInSandbox, findSandbox, qemuArgs, makeTar, readTar, safeName, LIMITS };

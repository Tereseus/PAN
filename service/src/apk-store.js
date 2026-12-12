// The app builds this hub hands out, for each of the two apps (board 1302, Dec 11):
//   debug   dev.pan.app            his and the test phones, published by android/publish-apk.py
//   release com.thepanproject.pan  the public app, signed with ΠAN's release key
// The app asks with ?app=<its own id>; no ?app= (every build before 0.5.152) is the debug app, as before.
// A patch is `zstd --patch-from=<old build>` of the new one: <base>.p<from>-<to>.zst beside the build,
// and a kept old build is <base>.v<code>.apk, from which the hub makes a missing patch itself.
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readdirSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { execFile } from 'child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUTS = join(__dirname, '..', '..', 'android', 'app', 'build', 'outputs', 'apk');
export const RELEASE_APP_ID = 'com.thepanproject.pan';

const KINDS = {
  debug: { dir: join(OUTPUTS, 'debug'), base: 'app-debug', file: 'pan-debug.apk' },
  release: { dir: join(OUTPUTS, 'release'), base: 'app-release', file: 'pan.apk' },
};

/** The build kind for the app named in ?app=; anything else (or nothing) is the debug app. */
export function apkKind(app) {
  return String(app || '') === RELEASE_APP_ID ? 'release' : 'debug';
}
export function apkFor(kind = 'debug', root = null) {
  const k = KINDS[kind] || KINDS.debug;
  const dir = root ? join(root, kind) : k.dir;
  return { kind, dir, base: k.base, file: k.file, apk: join(dir, `${k.base}.apk`), meta: join(dir, 'output-metadata.json') };
}

/** The build's versionCode from gradle's output-metadata.json, or 0. */
export function apkCurrentCode(kind = 'debug', root = null) {
  try { return Number((JSON.parse(readFileSync(apkFor(kind, root).meta, 'utf8')).elements || [])[0]?.versionCode) || 0; } catch { return 0; }
}
/** Builds a patch to `to` already exists from, newest first. */
export function apkPatches(to, kind = 'debug', root = null) {
  const a = apkFor(kind, root);
  try {
    const want = new RegExp(`^${a.base}\\.p(\\d+)-${Number(to)}\\.zst$`);
    return readdirSync(a.dir).map((f) => want.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((x, y) => y - x);
  } catch { return []; }
}
/** Older builds the hub still keeps, from which it can make a patch on request. */
export function apkKeptBuilds(to, kind = 'debug', root = null) {
  const a = apkFor(kind, root);
  try {
    const want = new RegExp(`^${a.base}\\.v(\\d+)\\.apk$`);
    return readdirSync(a.dir).map((f) => want.exec(f)).filter(Boolean).map((m) => Number(m[1])).filter((c) => c < to);
  } catch { return []; }
}
export function apkPatchFile(from, to, kind = 'debug', root = null) {
  const a = apkFor(kind, root);
  return join(a.dir, `${a.base}.p${Number(from)}-${Number(to)}.zst`);
}

// The service runs as SYSTEM, whose PATH has no Python: the per-user install is found by path.
export function apkPython() {
  if (process.env.PAN_PYTHON) return process.env.PAN_PYTHON;
  if (process.platform !== 'win32') return 'python3';
  try {
    for (const u of readdirSync('C:\\Users')) {
      const base = join('C:\\Users', u, 'AppData', 'Local', 'Programs', 'Python');
      let vers = [];
      try { vers = readdirSync(base).filter((v) => /^Python3\d+$/.test(v)).sort().reverse(); } catch { continue; }
      for (const v of vers) { const p = join(base, v, 'python.exe'); if (existsSync(p)) return p; }
    }
  } catch {}
  return 'python';
}

// A device can be on a build the hub still keeps with no patch from it, when it was away while
// builds were published (the car unit on Dec 10). The hub makes that patch itself with
// android/make-patch.py when the device says its build or asks for the patch. One at a time.
const _making = new Map();
let _queue = Promise.resolve();
export function ensureApkPatch(fromCode, kind = 'debug') {
  const a = apkFor(kind);
  const to = apkCurrentCode(kind);
  const from = Number(fromCode);
  if (!to || !Number.isInteger(from) || from <= 0 || from >= to) return Promise.resolve(false);
  const out = apkPatchFile(from, to, kind);
  if (existsSync(out)) return Promise.resolve(true);
  const old = join(a.dir, `${a.base}.v${from}.apk`);
  if (!existsSync(old)) return Promise.resolve(false);
  const key = `${kind}:${from}-${to}`;
  if (_making.has(key)) return _making.get(key);
  const job = _queue.then(() => new Promise((resolve) => {
    if (existsSync(out)) return resolve(true);
    const t = Date.now();
    execFile(apkPython(), [join(__dirname, '..', '..', 'android', 'make-patch.py'), old, a.apk, out],
      { windowsHide: true, timeout: 300000 }, (err, stdout, stderr) => {
        let ok = !err && existsSync(out);
        // A build published while this ran: the patch may be to it, not to `to`. Not kept.
        if (ok && apkCurrentCode(kind) !== to) { ok = false; try { unlinkSync(out); } catch {} }
        console.log(`[APK] ${kind} patch ${from} to ${to}: ${ok ? `${String(stdout).trim()} (${Date.now() - t} ms)` : `not made: ${String(stderr || err?.message || 'the build changed').trim().slice(-200)}`}`);
        resolve(ok);
      });
  }));
  _queue = job.catch(() => {});
  _making.set(key, job);
  job.finally(() => _making.delete(key));
  return job;
}

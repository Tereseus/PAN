// Jobs from the computer pool (board 1353; the owner, Dec 9 2026). This computer asks the hub for work
// (POST /api/v1/pool/pull) and runs only the job KINDS written here, with commands built by this file
// from checked fields: a job never carries a command line. Each job gets its own folder; its inputs
// come from the hub, its outputs go back with the same resumable pieces as result_put, and it stops
// the moment the owner touches the keyboard or mouse. Nothing here asks the hub to run anything.
//
// Kinds:
//   ffmpeg_encode {inputs: {src}, args: {preset: webm_vp9|mp4_h264, crf: 15..45}}
//   godot_look    {inputs: {code_tar?}, args: {console_cmds: [..], lite, solo, resolution, wait_s, timeout_s <= 600}}
//                 Runs in this computer's POOL COPY of its woe_tree (hardlinks, built once per base, with Godot's
//                 own cache files copied, not linked, so nothing it writes reaches the real tree). The job's code
//                 files are written into the pool copy and put back afterwards. user:// lands in the job folder.
//
// ⚠️ On the owner's own computers only. Before a friend's or a stranger's computer joins, jobs must run
// inside a Linux virtual machine (WSL2 on Windows) with no access to that computer's files (the owner's hard line).
import { spawn, execFile } from 'child_process';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import http from 'http';
import https from 'https';
import crypto from 'crypto';

const WIN = process.platform === 'win32';
const PULL_MS = 30_000;
const BEAT_MS = 30_000;
const YIELD_IDLE_S = 10;      // the owner touched it within this: the job stops
const CODE_EXT = /\.(gd|tscn|tres|json|cfg|gdshader|gdshaderinc|txt|csv|import)$/i;
const SAFE_NAME = /^[A-Za-z0-9._-]{1,120}$/;

// ── pure checks ────────────────────────────────────────────────────────────────────────────
/** Pure: the ffmpeg argv for a checked encode job, or { error }. */
export function ffmpegArgv(args = {}, src, outDir) {
  const crf = Number(args.crf ?? 32);
  if (!Number.isInteger(crf) || crf < 15 || crf > 45) return { error: 'crf must be 15 to 45' };
  if (args.preset === 'webm_vp9') return { argv: ['-y', '-nostdin', '-hide_banner', '-i', src, '-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0', '-row-mt', '1', '-c:a', 'libopus', path.join(outDir, 'out.webm')], out: 'out.webm' };
  if (args.preset === 'mp4_h264') return { argv: ['-y', '-nostdin', '-hide_banner', '-i', src, '-c:v', 'libx264', '-crf', String(crf), '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(outDir, 'out.mp4')], out: 'out.mp4' };
  return { error: 'preset must be webm_vp9 or mp4_h264' };
}

/** Pure: the Godot argv for a checked look job, or { error }. */
export function godotArgv(args = {}, godot, project) {
  const cmds = Array.isArray(args.console_cmds) ? args.console_cmds : [];
  if (!cmds.length || cmds.length > 40) return { error: 'console_cmds must be 1 to 40 commands' };
  for (const c of cmds) if (typeof c !== 'string' || !c.trim() || c.length > 300 || /[;\r\n\0]/.test(c)) return { error: 'a console command must be one line of up to 300 characters with no ;' };
  const res = String(args.resolution || '1280x720');
  if (!/^\d{3,4}x\d{3,4}$/.test(res)) return { error: 'resolution must look like 1280x720' };
  const wait = Number(args.wait_s ?? 20);
  if (!Number.isFinite(wait) || wait < 0 || wait > 300) return { error: 'wait_s must be 0 to 300' };
  const timeout = Number(args.timeout_s ?? 260);
  if (!Number.isFinite(timeout) || timeout < 30 || timeout > 600) return { error: 'timeout_s must be 30 to 600' };
  // The light world is two engine flags before the bare "--" (woe.py _look_engine_args): --noworldbuild skips
  // WorldBuild, --lite turns on the flat floor; --lite after "--" as well, as a game arg (Kali Cluster, Dec 9).
  const engine = args.lite ? ['--noworldbuild', '--lite'] : [];
  const argv = [godot, '--path', project, '--resolution', res, '--audio-driver', 'Dummy', ...engine, '--', '--devworld', '--devcmd=' + cmds.join(';'), '--devwait=' + wait, '--devquit'];
  if (args.lite) argv.push('--lite');
  if (args.solo !== false) argv.push('--solo');
  return { argv, timeout };
}

/** Pure: is this a code file path we write into the pool copy? */
export function okCodePath(rel) {
  const p = String(rel || '').replace(/\\/g, '/');
  return !!p && !p.startsWith('/') && !/^[A-Za-z]:/.test(p) && !p.split('/').some((s) => s === '..' || s === '' || s === '.godot') && CODE_EXT.test(p);
}

// ── the runner ────────────────────────────────────────────────────────────────────────────
export function startJobRunner({ hubHttp, deviceId, config = {}, machineStatus = () => null, idle = () => null, uploadFile, log = console.log }) {
  if (config.jobs === false) return;
  const base = path.join(process.env.LOCALAPPDATA || path.join(process.env.HOME || '.', '.local', 'share'), 'PAN', 'jobs');
  let busy = false;
  const current = { id: null, cancel: false };

  const req = (method, p, body = null, timeoutMs = 20_000) => new Promise((resolve) => {
    const mod = hubHttp.startsWith('https') ? https : http;
    const u = new URL(hubHttp + p);
    const data = body ? JSON.stringify(body) : null;
    const r = mod.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, timeout: timeoutMs, rejectUnauthorized: false,
      headers: { 'User-Agent': 'PAN-Client/1.0', 'X-Device-Id': deviceId, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(s) }); } catch { resolve({ status: res.statusCode, body: null }); } });
    });
    r.on('error', () => resolve({ status: 0, body: null }));
    r.on('timeout', () => r.destroy());
    if (data) r.write(data); r.end();
  });

  const download = (p, file) => new Promise((resolve, reject) => {
    if (!/^\/api\/v1\/pool\/[A-Za-z0-9._/-]+$/.test(p)) return reject(new Error('an input must be a /api/v1/pool/ path on the hub'));
    const mod = hubHttp.startsWith('https') ? https : http;
    const u = new URL(hubHttp + p);
    mod.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { 'X-Device-Id': deviceId }, rejectUnauthorized: false, timeout: 120_000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`input answered ${res.statusCode}`)); }
      const out = fs.createWriteStream(file); res.pipe(out); out.on('finish', () => out.close(resolve)); out.on('error', reject);
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('input timed out')); });
  });

  function kinds() {
    const st = machineStatus() || {};
    const k = [];
    if (st.tools?.ffmpeg) k.push('ffmpeg_encode');
    if (st.tools?.godot && (st.data || []).some((d) => d.name === 'woe_tree' && d.present) && st.desktop_session) k.push('godot_look');
    return k;
  }

  function killTree(child) {
    if (!child || child.exitCode != null) return;
    if (WIN) execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } }
  }

  /** Runs argv with the owner watch, the time limit and an optional "done when this file exists" guard. */
  function runWatched(argv, { cwd, env, logFile, timeoutS, jobId, doneFile = null }) {
    return new Promise((resolve) => {
      const lf = fs.openSync(logFile, 'w');
      const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, windowsHide: true, detached: !WIN, stdio: ['ignore', lf, lf] });
      const t0 = Date.now(); let why = null; let shotAt = null;
      const tick = setInterval(async () => {
        const i = idle();
        if (Number.isFinite(i) && i < YIELD_IDLE_S && (machineStatus() || {}).desktop_session) { why = 'yielded'; killTree(child); }
        else if (Date.now() - t0 > timeoutS * 1000) { why = 'timeout'; killTree(child); }
        else if (doneFile && !shotAt && doneFile()) shotAt = Date.now();
        else if (shotAt && Date.now() - shotAt > 45_000) { why = 'quit_hang'; killTree(child); }   // the look is complete; the game hung quitting
      }, 2000);
      const beat = setInterval(() => { if (current.cancel && !why) { why = 'cancelled'; killTree(child); } }, 2000);
      child.on('exit', (code) => { clearInterval(tick); clearInterval(beat); try { fs.closeSync(lf); } catch {} resolve({ rc: code, why, secs: Math.round((Date.now() - t0) / 1000) }); });
      child.on('error', (e) => { clearInterval(tick); clearInterval(beat); try { fs.closeSync(lf); } catch {} resolve({ rc: -1, why: 'could not start: ' + e.message, secs: 0 }); });
    });
  }

  // A rename across drives (the pool copy on H:, the job folder on C:) fails with EXDEV: copy, then remove (Dec 9).
  async function moveFile(from, to) {
    try { await fsp.rename(from, to); }
    catch (e) { if (e.code !== 'EXDEV') throw e; await fsp.copyFile(from, to); await fsp.rm(from, { force: true }); }
  }

  // ── the pool copy of woe_tree (godot_look) ──
  async function walk(dir, rel = '', out = []) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r, out); else if (e.isFile()) out.push(r);
    }
    return out;
  }
  // Many at once: one at a time made 30 files a second on the Predator's USB disk (Dec 9).
  async function eachLimited(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
  }
  const cacheCopy = (rel) => rel.startsWith('.godot/') && !rel.startsWith('.godot/imported/');
  async function place(tree, mirror, rel, replace = false) {
    const src = path.join(tree, rel); const dst = path.join(mirror, rel);
    if (!replace && fs.existsSync(dst)) return;   // already there: a build that was cut off goes on
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    if (replace) await fsp.rm(dst, { force: true });
    // Godot's own cache is written in place at run time: a copy, so a write never reaches the real tree.
    if (cacheCopy(rel)) await fsp.copyFile(src, dst);
    else { try { await fsp.link(src, dst); } catch { await fsp.copyFile(src, dst); } }
  }
  async function poolCopy(tree, baseHash) {
    const root = path.join(path.dirname(tree), 'pan-pool');   // same disk, so hardlinks work
    const mirror = path.join(root, 'proj');
    const stateFile = path.join(root, 'pool.json');
    let state = {}; try { state = JSON.parse(await fsp.readFile(stateFile, 'utf8')); } catch {}
    const base = baseHash || 'any';
    if (state.base === base && fs.existsSync(mirror)) return mirror;
    if (state.built && fs.existsSync(mirror)) {
      // A new base: only code and Godot's cache can have changed in a way a hardlink would miss
      // (a file replaced, not written in place); those are put in again, the rest stays.
      log(`[jobs] pool copy: refreshing code files for base ${base}`);
      const files = (await walk(tree)).filter((rel) => CODE_EXT.test(rel) || cacheCopy(rel));
      await eachLimited(files, 32, (rel) => place(tree, mirror, rel, true));
    } else {
      log(`[jobs] building the pool copy of ${tree} (hardlinks; Godot's cache copied; goes on from what is there)`);
      const files = await walk(tree);
      let done = 0;
      await eachLimited(files, 48, async (rel) => { await place(tree, mirror, rel); if (++done % 10000 === 0) log(`[jobs] pool copy: ${done} of ${files.length}`); });
    }
    await fsp.writeFile(stateFile, JSON.stringify({ base, built: Date.now() }));
    log('[jobs] pool copy ready');
    return mirror;
  }

  async function runJob(job) {
    const dir = path.join(base, String(job.id));
    await fsp.mkdir(path.join(dir, 'in'), { recursive: true }); await fsp.mkdir(path.join(dir, 'out'), { recursive: true });
    const report = { device_id: deviceId, rc: null, why: null, secs: 0, outputs: [], log_tail: '' };
    const inputs = {};
    for (const [name, p] of Object.entries(job.inputs || {})) {
      if (!SAFE_NAME.test(name)) throw new Error('bad input name');
      inputs[name] = path.join(dir, 'in', name);
      await download(String(p), inputs[name]);
    }
    const logFile = path.join(dir, 'job.log');
    let outFiles = [];
    if (job.kind === 'ffmpeg_encode') {
      const st = machineStatus() || {};
      if (!inputs.src) throw new Error('no src input');
      const a = ffmpegArgv(job.args, inputs.src, path.join(dir, 'out'));
      if (a.error) throw new Error(a.error);
      Object.assign(report, await runWatched([st.tools.ffmpeg.path, ...a.argv], { cwd: dir, env: {}, logFile, timeoutS: 3600, jobId: job.id }));
      if (report.rc === 0) outFiles = [path.join(dir, 'out', a.out)];
    } else if (job.kind === 'godot_look') {
      const st = machineStatus() || {};
      const tree = (st.data || []).find((d) => d.name === 'woe_tree')?.path;
      const mirror = await poolCopy(tree, job.inputs?.base_hash || job.args?.base_hash);
      const a = godotArgv(job.args, st.tools.godot.path, mirror);
      if (a.error) throw new Error(a.error);
      // The job's own code files go into the pool copy (unlinked first) and are put back afterwards.
      const written = [];
      if (inputs.code_tar) {
        const x = path.join(dir, 'code'); await fsp.mkdir(x, { recursive: true });
        await new Promise((ok, no) => execFile('tar', ['-xf', inputs.code_tar, '-C', x], { windowsHide: true }, (e) => (e ? no(e) : ok())));
        for (const rel of await walk(x)) {
          if (!okCodePath(rel)) throw new Error(`not a code file the pool takes: ${rel}`);
          const dst = path.join(mirror, rel);
          await fsp.mkdir(path.dirname(dst), { recursive: true });
          await fsp.rm(dst, { force: true });
          await fsp.copyFile(path.join(x, rel), dst);
          written.push(rel);
        }
      }
      const shots = path.join(mirror, 'tools', 'render', '_shots');
      await fsp.mkdir(shots, { recursive: true });
      const before = new Set(await fsp.readdir(shots));
      const userDir = path.join(dir, 'user');
      const env = WIN ? { APPDATA: userDir } : { XDG_DATA_HOME: userDir };
      try {
        Object.assign(report, await runWatched(a.argv, { cwd: mirror, env, logFile, timeoutS: a.timeout, jobId: job.id,
          doneFile: () => { try { return fs.readdirSync(shots).some((f) => f.endsWith('.png') && !before.has(f)); } catch { return false; } } }));
      } finally {
        for (const rel of written) {   // put the pool copy back as the tree has it
          const dst = path.join(mirror, rel); const src = path.join(tree, rel);
          await fsp.rm(dst, { force: true });
          if (fs.existsSync(src)) { try { await fsp.link(src, dst); } catch { await fsp.copyFile(src, dst); } }
        }
      }
      for (const f of await fsp.readdir(shots)) if (!before.has(f) && /\.(png|webm|mp4|avi)$/i.test(f)) {
        const to = path.join(dir, 'out', f); await moveFile(path.join(shots, f), to); outFiles.push(to);
      }
      if (report.why === 'quit_hang') report.rc = 0;
    } else throw new Error(`this computer does not run ${job.kind}`);
    outFiles.push(logFile);
    try { report.log_tail = (await fsp.readFile(logFile, 'utf8')).slice(-2000); } catch {}
    for (const f of outFiles) {
      const buf = await fsp.readFile(f);
      const name = path.basename(f);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const t = await req('POST', '/api/v1/results/uploads', { job: `pool-${job.id}`, name, size: buf.length, sha256 });
      if (t.body?.ok) { const u = await uploadFile(f, t.body.path); report.outputs.push({ name, size: buf.length, sha256, sent: !!u?.ok }); }
    }
    return report;
  }

  async function pullOnce() {
    if (busy) return;
    const k = kinds();
    if (!k.length) return;
    const r = await req('POST', '/api/v1/pool/pull', { device_id: deviceId, kinds: k });
    const job = r.status === 200 ? r.body?.job : null;
    if (!job || !job.id || !k.includes(job.kind)) return;
    busy = true;
    Object.assign(current, { id: job.id, cancel: false });
    log(`[jobs] ${job.kind} ${job.id} started`);
    // Beats for the whole job, from the first moment (inputs, the pool copy, the run): the queue
    // takes a job back when its beats stop (Dec 9: the first look sent none while the copy was built).
    const sendBeat = async () => { const r = await req('POST', `/api/v1/pool/jobs/${job.id}/beat`, { device_id: deviceId }); if (r.body?.cancel) current.cancel = true; };
    sendBeat();
    const beat = setInterval(sendBeat, BEAT_MS);
    let report;
    try { report = await runJob(job); } catch (e) { report = { device_id: deviceId, rc: -1, why: e.message, outputs: [] }; }
    finally { clearInterval(beat); }
    await req('POST', `/api/v1/pool/jobs/${job.id}/done`, report, 60_000);
    log(`[jobs] ${job.kind} ${job.id} ended: rc ${report.rc}${report.why ? ', ' + report.why : ''}, ${report.outputs?.length || 0} file(s) back`);
    busy = false;
  }

  setInterval(() => { pullOnce().catch((e) => { busy = false; log('[jobs] ' + e.message); }); }, PULL_MS).unref?.();
}

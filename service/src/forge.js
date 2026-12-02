// Forge: a drafted fix for a fault, made at night and kept for review (board 459, Dec 2).
//
// The faults list (fault-reports.js) holds what went wrong: a hub fault seen again and again, turns
// that got slower after a code update (perf-watch.js), his complaints with a diagnosis. Once a night
// (01:00 to 07:00 US Eastern, out of peak hours), Forge takes one of them, copies the hub's running
// code into its own folder, and asks his own Claude (the Claude program, signed in as him) to fix
// it there and to add or fix a test. Then it runs the tests Claude touched, keeps the diff, the
// summary and the test results on the report, and says so in the Π thread.
//
// It never puts anything live and never commits: a Claude session reviews the diff and deploys it
// with the usual steps (test on dev, a quiet moment, the swap). Claude works on the copy only, may
// read and edit files and run the test files, nothing else, with no MCP servers, and every program
// it runs gets a data folder of its own, never his.
//
// Settings: forge ('on' default, 'off'), forge_model (default: the diagnosis model, his own Claude).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { get } from './db.js';
import { getDataDir } from './platform.js';
import { faultReports, getReport, updateReport } from './fault-reports.js';
import { anonymizeForAI } from './anonymize.js';

const SRC = dirname(fileURLToPath(import.meta.url));            // service/src as it runs
const SERVICE = dirname(SRC);
const NIGHT = { from: 1, to: 7 };                               // hours, US Eastern
const RUN_MS = 30 * 60_000;

function setting(key, dflt) {
  try { const r = get('SELECT value FROM settings WHERE key = :k', { ':k': key }); return r ? String(r.value).replace(/^"|"$/g, '').trim() : dflt; }
  catch { return dflt; }
}

/** Pure: the hour now in US Eastern. */
export function easternHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
}

/** Pure: the report Forge would take next, or null. A fix is drafted once per report. */
export function pickReport(rows) {
  const fit = (r) => {
    if (r.fix_state) return false;
    if (r.kind === 'fault') return r.part === 'hub' && (r.times >= 2 || /^turns got slower/.test(r.what || ''));
    if (!['complaint', 'his_report', 'app'].includes(r.kind) || !r.diagnosis) return false;
    // A diagnosis that found nothing to fix gives Forge nothing to go on.
    return /\bfix:/i.test(r.diagnosis) && !/do not show the problem|don't show the problem/i.test(r.diagnosis);
  };
  return [...rows].filter(fit).sort((a, b) => (b.last_at || 0) - (a.last_at || 0))[0] || null;
}

/** Pure: what Claude is asked, anonymized. */
export function forgePrompt(r) {
  const lines = [
    'You are fixing a fault in PAN, a personal voice assistant. This folder is a copy of the hub\'s running code (service/src, Node.js ES modules).',
    r.kind === 'fault' ? `The hub kept this fault ${r.times} time(s): "${r.what}". Detail: ${r.detail || '(none)'}`
      : `The owner reported: "${r.his_words || ''}"`,
    r.diagnosis ? `A first diagnosis said:\n${r.diagnosis}` : '',
    (r.turns || []).length ? `His last turns before it, oldest first:\n${r.turns.slice(-6).map((t) => `- he said: ${t.he_said || '(nothing)'} / PAN said: ${t.pan_said || '(nothing)'} / path ${t.path || '?'}, model ${t.model || '?'}`).join('\n')}` : '',
    'Rules:',
    '- Find the cause in the code first. Change as little as possible. Comments in plain words.',
    '- Never decide behaviour with word lists or regular expressions over what a person says: it must work in any language and slang.',
    '- Add or fix a test in service/src/__tests__/ that fails before your change and passes after, and run it with: node service/src/__tests__/<name>.test.js',
    '- If you cannot find the cause, change nothing and say so.',
    'End with one line of JSON only: {"summary": "what you changed and why, two sentences", "tests": ["service/src/__tests__/x.test.js"], "sure": true or false}',
  ];
  return anonymizeForAI(lines.filter(Boolean).join('\n\n'));
}

const run = (cmd, args, opts) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) =>
    resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout || ''), err: String(stderr || '') }));
});

/** Pure: the last JSON line of Claude's answer, or null. */
export function lastJson(text) {
  const lines = String(text || '').trim().split('\n').reverse();
  for (const l of lines) {
    const m = l.trim().match(/^\{.*\}$/);
    if (m) { try { return JSON.parse(m[0]); } catch {} }
  }
  return null;
}

/**
 * Draft a fix for one report. ask(prompt, { cwd, env, model }) runs Claude there (tests pass their
 * own). Returns { state, summary, tests } and keeps it on the report.
 */
export async function forge(id, { ask = null, now = Date.now() } = {}) {
  const r = getReport(id);
  if (!r) return null;
  const work = join(getDataDir(), 'forge', `r${id}`);
  const keep = (fields) => { updateReport(id, { ...fields, fix_at: now }); return fields; };
  try {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(join(work, 'service'), { recursive: true });
    // The code only: not the big local folders (data, evals) and not old backups.
    const skip = new Set(['data', 'evals', 'node_modules'].map((d) => join(SRC, d)));
    cpSync(SRC, join(work, 'service', 'src'), { recursive: true, filter: (p) => !skip.has(p) && !/\.pre-[^\\/]*$/.test(p) });
    writeFileSync(join(work, 'service', 'package.json'), readFileSync(join(SERVICE, 'package.json')));
    symlinkSync(join(SERVICE, 'node_modules'), join(work, 'service', 'node_modules'), 'junction');
    const scratch = join(work, '.data');
    mkdirSync(scratch, { recursive: true });
    const git = (...a) => run('git', ['-c', 'user.name=forge', '-c', 'user.email=forge@localhost', '-c', 'core.autocrlf=false', ...a], { cwd: work });
    writeFileSync(join(work, '.gitignore'), 'service/node_modules\n.data/\n');
    const base = await git('init', '-q');
    if (!base.ok) throw new Error(`git did not start: ${base.err.slice(0, 200)}`);
    await git('add', '-A'); await git('commit', '-qm', 'base');

    const { claudeConfigDir, claudeProgram } = await import('./smart-model.js');
    const cfg = claudeConfigDir();
    const env = { ...process.env, ...(cfg ? { CLAUDE_CONFIG_DIR: cfg } : {}), PAN_DATA_DIR: scratch, PAN_DEV: '1', PAN_NO_FAULT_WATCH: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
    let model = setting('forge_model', '');
    if (!model) {
      const { smartModel, DEFAULT_SMART_MODEL } = await import('./smart-model-pick.js');
      const m = smartModel();
      model = /^(?:anthropic:|claude-)/.test(m) ? m : DEFAULT_SMART_MODEL;
    }
    model = model.replace(/^anthropic:/, '');
    const prompt = forgePrompt(r);
    const call = ask || (async (p, o) => {
      const cli = claudeProgram();
      if (!cli) return { ok: false, out: '', err: 'no Claude program' };
      return run(process.execPath, [cli, '-p', p, '--model', o.model, '--permission-mode', 'acceptEdits',
        '--allowedTools', 'Read,Edit,Write,Grep,Glob,Bash(node service/src/__tests__/*)',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence'], { cwd: o.cwd, env: o.env, timeout: RUN_MS });
    });
    console.log(`[forge] drafting a fix for report #${id} with ${model}`);
    const res = await call(prompt, { cwd: work, env, model });
    const said = lastJson(res.out) || {};

    await git('add', '-A');
    const diff = (await git('diff', '--cached', '--no-color')).out;
    const files = (await git('diff', '--cached', '--name-only')).out.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!diff.trim()) return keep({ fix_state: 'no_change', fix_summary: String(said.summary || res.err || 'Claude changed nothing.').slice(0, 1000) });

    // The tests: the ones it named and every test file it touched, each on its own scratch data.
    const tests = [...new Set([...(Array.isArray(said.tests) ? said.tests : []), ...files.filter((f) => /__tests__\/.+\.test\.js$/.test(f))])]
      .filter((t) => /^service\/src\/__tests__\/[\w.-]+\.test\.js$/.test(t) && existsSync(join(work, t))).slice(0, 8);
    const results = [];
    for (const t of tests) {
      const tr = await run(process.execPath, [t], { cwd: work, env: { ...env, PAN_DATA_DIR: join(scratch, t.replace(/\W+/g, '_')) }, timeout: 180_000 });
      results.push({ test: t, pass: tr.ok, tail: (tr.out + tr.err).trim().split('\n').slice(-2).join(' ').slice(0, 300) });
    }
    const passed = results.length > 0 && results.every((x) => x.pass);
    const state = passed ? (said.sure === false ? 'drafted_unsure' : 'drafted') : results.length ? 'tests_fail' : 'no_tests';
    const out = keep({ fix_state: state, fix_summary: String(said.summary || '').slice(0, 1000), fix_diff: diff.slice(0, 200_000), fix_tests: JSON.stringify(results) });
    try {
      const { panNotify } = await import('./pan-notify.js');
      const what = r.kind === 'fault' ? r.what : `your report "${String(r.his_words || '').slice(0, 80)}"`;
      panNotify('forge', `A fix is drafted for report #${id}`,
        `For ${what}: ${out.fix_summary || 'see the diff'} Tests: ${results.filter((x) => x.pass).length} of ${results.length} pass. ` +
        `Files: ${files.join(', ')}. Nothing is live; a Claude session can review it and put it live.`, { severity: 'info', metadata: { kind: 'forge', report: id, state } });
    } catch {}
    console.log(`[forge] report #${id}: ${state}, ${files.length} files, tests ${results.filter((x) => x.pass).length}/${results.length}`);
    return out;
  } catch (e) {
    console.warn(`[forge] report #${id} failed: ${e.message}`);
    return keep({ fix_state: 'failed', fix_summary: String(e.message).slice(0, 500) });
  }
}

/** Once a night, one report. Started from fault-reports.js with the other watchers. */
let _started = false, _busy = false;
export function watchForge({ every = 30 * 60_000 } = {}) {
  if (_started) return;
  _started = true;
  const lastFile = () => join(getDataDir(), 'forge', 'last.json');
  const tick = async () => {
    if (_busy || setting('forge', 'on') === 'off') return;
    const h = easternHour();
    if (h < NIGHT.from || h >= NIGHT.to) return;
    const day = new Date().toISOString().slice(0, 10);
    try { if (JSON.parse(readFileSync(lastFile(), 'utf8')).day === day) return; } catch {}
    const pick = pickReport(faultReports(100));
    if (!pick) return;
    _busy = true;
    try {
      mkdirSync(dirname(lastFile()), { recursive: true });
      writeFileSync(lastFile(), JSON.stringify({ day, report: pick.id }));
      await forge(pick.id);
    } finally { _busy = false; }
  };
  const t = setInterval(() => { tick().catch((e) => console.warn('[forge]', e.message)); }, every);
  t.unref?.();
}

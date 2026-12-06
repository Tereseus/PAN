// The hub's health for Settings > Diagnostics (diagnostics.js, the owner Nov 28).
// Usage: node service/src/__tests__/diagnostics.test.js
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'pan-diag-'));
process.env.PAN_DATA_DIR = dir;
process.env.PAN_DEV = '1';
process.env.PAN_HUB_OLLAMA_URL = 'http://127.0.0.1:9';   // nothing there: the section is left out
await import('../db.js');   // opened at boot on the hub; a cold open here takes over a second
const D = await import('../diagnostics.js');
const { timingFile } = await import('../voice-timing.js');
const { BUDGET_MS } = await import('../step-budget.js');

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

const turn = (at, device, first, done, slowStep = ['projects_check', 3]) => ({ at, device, stage: 'steps', steps: [
  ['turn_opened', 0, 0], ['voice_id', 40, 40], ['hub_hears_again', 340, 300], [slowStep[0], 340 + slowStep[1], slowStep[1]],
  ['voice_model_first_words', first - 5, first - 345 - slowStep[1]], ['first_words_sent', first, 5], ['reply_done', done, done - first],
] });

await t('speed per device from real turns, the slowest turn and its slowest part', () => {
  const rows = [turn(1, 'car', 700, 2500), turn(2, 'car', 900, 3000), turn(3, 'car', 1500, 9000, ['projects_check', 1400]),
    turn(4, 'pixel', 600, 2000), turn(5, 'pixel-bench', 100, 200), { ...turn(6, 'pixel', 50, 60), bench: true }];
  const s = D.speedSummary(rows);
  assert.equal(s.length, 2);
  const car = s[0];
  assert.equal(car.device, 'car');
  assert.equal(car.turns, 3);
  assert.equal(car.first_words_p50_ms, 900);
  assert.equal(car.first_words_p90_ms, 900);   // floor((3-1)*0.9) = 1: the second of three
  assert.equal(car.whole_p50_ms, 3000);
  assert.equal(car.slowest_ms, 9000);
  assert.equal(car.slowest_part, 'reply_done');   // 7500 ms after the first words
  const pixel = s.find((x) => x.device === 'pixel');
  assert.equal(pixel.turns, 1);                 // bench rows are left out
  assert.equal(pixel.whole_p50_ms, 2000);
  assert.deepEqual(D.speedSummary([]), []);
});

await t('a turn with no reply_done counts its last step as whole', () => {
  const [s] = D.speedSummary([{ at: 1, device: 'car', steps: [['turn_opened', 0, 0], ['voice_id', 3000, 3000]] }]);
  assert.equal(s.whole_p50_ms, 3000);
  assert.equal(s.first_words_p50_ms, null);
  assert.equal(s.slowest_part, 'voice_id');
});

await t('steps over budget give the count and the worst time', () => {
  const o = D.overBudget([turn(1_000_000, 'car', 700, 2500), turn(2_000_000, 'car', 2300, 4000, ['projects_check', 1492])]);
  const p = o.find((x) => x.step === 'projects_check');
  assert.equal(p.count, 1);
  assert.equal(p.worst_ms, 1492);
  assert.equal(p.budget_ms, BUDGET_MS.projects_check);
  assert.ok(o.some((x) => x.step === 'first_words_from_start'));
  // A turn while a bench ran is not held against a step.
  assert.deepEqual(D.overBudget([turn(2_000_000, 'car', 2300, 4000, ['projects_check', 1492])], [2_000_000 - 60_000]), []);
});

await t('today is read from the voice-timing files, bench lines only as times', async () => {
  const now = Date.now();
  const real = timingFile(now, false, dir);
  const bench = timingFile(now, true, dir);
  const old = now - 3 * 86400_000;
  writeFileSync(real, [
    JSON.stringify({ at: now - 1000, turn: 'a', stage: 'total', ms: 1 }),
    JSON.stringify(turn(now - 900, 'car', 700, 2500)),
    JSON.stringify({ ...turn(now - 800, 'car-bench', 700, 2500) }),
    JSON.stringify(turn(old, 'car', 700, 2500)),
    'not json',
  ].join('\n') + '\n');
  writeFileSync(bench, JSON.stringify({ at: now - 500, bench: true, stage: 'steps', steps: [] }) + '\n');
  const { rows, bench: ats } = await D.readToday(now, dir);
  // A turn a few ms before midnight would not be today; this one is.
  if (D.localDay(now - 900) === D.localDay(now)) assert.equal(rows.length, 1);
  assert.ok(ats.includes(now - 500));
  assert.ok(ats.includes(now - 800));
});

await t('turn audio totals from the index', async () => {
  const day = D.localDay(Date.now());
  const a = D.audioTotals([{ file: `${day}/t1.wav`, ms: 1000 }, { file: '2026-01-01/t0.wav', ms: 2000 }, { nope: 1 }], day);
  assert.equal(a.kept_today, 1);
  assert.equal(a.total_files, 2);
  assert.equal(a.total_gb, Math.round(((3000 * 32 + 88) / 1e9) * 100) / 100);
  mkdirSync(join(dir, 'turn-audio'), { recursive: true });
  writeFileSync(join(dir, 'turn-audio', 'index-2026-01.jsonl'), JSON.stringify({ at: 1, turn: 'x', file: `${day}/x.wav`, ms: 500, phone: 'words' }) + '\n');
  const r = await D.readTurnAudio(Date.now(), dir);
  assert.equal(r.kept_today, 1);
  assert.equal(r.total_files, 1);
});

await t('the Craft from the Carrier swap history', () => {
  const h = [
    { ts: 300, phase: 'confirmed', primary_craft_id: 123, primary_commit: 'abc1234' },
    { ts: 200, phase: 'live', new_craft_id: 123, new_commit: 'abc1234' },
    { ts: 100, phase: 'started', new_craft_id: 123 },
  ];
  assert.deepEqual(D.craftFromHistory(h, '123'), { commit: 'abc1234', live_since: 200 });
  assert.equal(D.craftFromHistory(h, '999'), null);
});

await t('models loaded from Ollama ps', () => {
  const m = D.loadedModels({ models: [{ name: 'pan-gemma-r4:latest', size: 5_234_000_000, expires_at: '2026-11-28T20:00:00Z' }] });
  assert.deepEqual(m, [{ name: 'pan-gemma-r4:latest', size_gb: 5.2, until: '2026-11-28T20:00:00Z' }]);
  assert.deepEqual(D.loadedModels({}), []);
});

await t('voice picks name each role by where it runs', () => {
  const s = { voice_student_model: '"reader:syrinx-lfm-r24:latest"', voice_student_backup: '', voice_hub_paths: 'all',
    voice_hub_paths_model: '', voice_world_model: 'ollama:pan-gemma-r4:latest' };
  const p = D.voicePicks((k) => s[k] || '', 'anthropic:claude-sonnet-5-5');
  assert.deepEqual(p, { voice: 'Hub: Syrinx, the voice model', backup: null, bigger: 'Hub: Gemma, tuned', smart: 'Cloud: Claude Sonnet 5.5' });
  // A bench only model is not his.
  assert.equal(D.voicePicks((k) => ({ voice_world_model: 'bench=ollama:x:latest' })[k] || '', 'cli:codex').bigger, null);
});

await t('errors in the last hour, newest first', () => {
  const now = 10_000_000;
  const list = [{ at: now - 7200_000, text: 'old' }, { at: now - 60_000, text: 'a' }, { at: now - 1000, text: 'b' }];
  const e = D.errorsSince(now - 3600_000, now, list);
  assert.equal(e.errors_last_hour, 2);
  assert.deepEqual(e.recent_errors.map((x) => x.text), ['b', 'a']);
});

await t('the whole answer: every section on its own, under a second', async () => {
  const quiet = console.error;
  console.error('[test] a made up failure');
  const t0 = Date.now();
  const d = await D.buildDiagnostics();
  const took = Date.now() - t0;
  assert.ok(took < 1000, `took ${took} ms`);
  assert.equal(d.ok, true);
  assert.ok(Number.isFinite(d.uptime_s));
  assert.ok(Array.isArray(d.speed_today));
  assert.ok(Array.isArray(d.over_budget_today));
  assert.equal(d.models_loaded, undefined);   // no Ollama in the test: left out, the rest still answer
  assert.ok(d.errors_last_hour >= 1);
  assert.ok(d.recent_errors.some((e) => /made up failure/.test(e.text)));
  assert.ok(d.turn_audio && Number.isFinite(d.turn_audio.total_files));
  console.error = quiet;
  console.log('  sections:', Object.keys(d).join(', '), `(${took} ms)`);
});

console.log(`${n} passed`);
process.exit(0);

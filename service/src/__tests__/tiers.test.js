// node --test service/src/__tests__/tiers.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tierSpeeds, shortName, benchFor, hubRows, turnBreakdown, trialResult, TRY_LINES } from '../tiers.js';

const NOW = Date.UTC(2026, 10, 28, 20);
const L = (o) => JSON.stringify(o);
const steps = (turn, at, tier, first_out_ms) => L({ at, turn, stage: 'steps', steps: [], parts: { tier, first_out_ms } });
const phone = (turn, at, first_ms) => L({ at, turn, stage: 'phone', first_ms });

test('his speed per step: the phone clock when sent, else the hub clock', () => {
  const lines = [
    steps('a', NOW - 1000, 'hub', 2000), phone('a', NOW - 900, 3000),
    steps('b', NOW - 800, 'hub', 4000),
    steps('c', NOW - 700, 'cloud', 5000), phone('c', NOW - 600, 6000),
  ];
  const s = tierSpeeds(lines, NOW);
  assert.deepEqual(s.hub, { avg_ms: 3500, turns: 2 });
  assert.deepEqual(s.smart, { avg_ms: 6000, turns: 1 });
  assert.equal(s.phone, null);
});

test('bench turns, old turns and broken lines are left out; only the last 30 count', () => {
  const lines = ['not json', '', L({ at: NOW, turn: 'x', stage: 'steps', bench: true, parts: { tier: 'hub', first_out_ms: 99999 } }),
    steps('old', NOW - 20 * 86_400_000, 'hub', 99999)];
  for (let i = 0; i < 40; i++) lines.push(steps(`t${i}`, NOW - 100_000 + i, 'hub', i < 10 ? 50_000 : 1000));
  assert.deepEqual(tierSpeeds(lines, NOW).hub, { avg_ms: 1000, turns: 30 });
});

test('a turn with no first word or no step is not counted', () => {
  const s = tierSpeeds([steps('a', NOW, 'hub', null), steps('b', NOW, null, 1200), phone('c', NOW, 900)], NOW);
  assert.equal(s.hub, null);
});

test('model names in a few words', () => {
  assert.equal(shortName('ollama:pan-gemma-r4:latest'), 'Gemma r4');
  assert.equal(shortName('pan-gemma-r4:latest'), 'Gemma r4');
  assert.equal(shortName('ollama:gemma4:e2b'), 'Gemma e2b');
  assert.equal(shortName('reader:syrinx-lfm-r24:latest'), 'Syrinx r24');
  assert.equal(shortName('qwen3-embedding:0.6b'), 'Qwen3');
  assert.equal(shortName('pan-granite-r2-q4:latest'), 'Granite r2');
  assert.equal(shortName(''), '');
});

test('bench lines come from the table, else "not benched yet"', () => {
  const t = { steward: { 'pan-gemma-r4': '88% right · 5.3 s' } };
  assert.equal(benchFor('steward', 'ollama:pan-gemma-r4:latest', t), '88% right · 5.3 s');
  assert.equal(benchFor('steward', 'ollama:gemma4:e2b', t), 'not benched yet');
  assert.equal(benchFor('dream', 'ollama:gemma4:e2b', t), 'not benched yet');
});

test('the hub rows are read from the settings and the job models, nothing made up', () => {
  const set = { voice_student_model: 'reader:syrinx-lfm-r24:latest', voice_world_model: 'ollama:pan-gemma-r4:latest',
    guardian_model: 'pan-gemma-r4:latest', sensitivity_model: 'pan-gemma-r4:latest', embedding_model: 'qwen3-embedding:0.6b' };
  const jobs = { dream: 'ollama:gemma4:e2b', 'smart-steward': 'ollama:pan-gemma-r4:latest', consolidation: 'ollama:pan-gemma-r4:latest', 'task-reconcile': 'ollama:pan-gemma-r4:latest' };
  const rows = hubRows((k) => set[k] || '', (c) => jobs[c]);
  assert.deepEqual(rows.map((r) => r.label), ['Talks', 'Answers', 'Hearing', 'Pictures', 'Services', 'Voice ID', 'Memory search']);
  assert.ok(rows.every((r) => r.about), 'every line says what it does');
  assert.equal(rows[3].name, 'Moondream');
  const svc = rows[4].group;
  assert.deepEqual(svc.map((r) => r.label), ['Dream cycle', 'Steward', 'Memory filing', 'Task check', 'Safety scan', 'Privacy level']);
  assert.equal(svc[0].name, 'Gemma e2b');
  assert.equal(svc[0].bench, 'not benched yet');
  assert.equal(rows[0].name, 'Syrinx r24');
  assert.equal(rows[6].name, 'Qwen3');
  // A line ΠAN can change carries its setting and the hub's models, with our numbers.
  const ch = hubRows((k) => set[k] || '', (c) => jobs[c], { choices: { voice_world_model: ['ollama:pan-gemma-r4:latest'], voice_student_model: [] } });
  assert.equal(ch[1].key, 'voice_world_model');
  assert.deepEqual(ch[1].choices, [{ id: 'ollama:pan-gemma-r4:latest', name: 'Gemma r4', bench: '86% right · 1.0 s' }]);
  assert.equal(ch[0].key, undefined);
  assert.equal(hubRows(() => '', () => '')[1].name, 'none set');
  assert.equal(hubRows((k) => (k === 'voice_world_model' ? 'bench=ollama:phi4-mini:3.8b' : ''), () => '')[1].name, 'off');
  assert.equal(shortName('ollama:phi4-mini:3.8b'), 'Phi 4 mini');
});

test('where a turn\'s time goes: parts per model and reading and writing speed (board 1065)', () => {
  const T = (turn, at, model, hub, out, first) => L({ at, turn, stage: 'steps', steps: [], parts: { model_id: model, hub_ms: hub, first_out_ms: out, model_first_ms: first } });
  const R = (turn, at, o) => L({ at, turn, stage: 'reads', ...o });
  const lines = [
    T('a', NOW - 1000, 'reader:syrinx-lfm-r24:latest', 200, 1400, 1100), L({ at: NOW - 900, turn: 'a', stage: 'phone', up_ms: 100, first_ms: 1600 }),
    R('a', NOW - 990, { server: 'reader', part: 'who', fresh: 400, read_ms: 1000, wrote: 1, write_ms: 0 }),
    R('a', NOW - 980, { server: 'reader', part: 'reply', wrote: 30, write_ms: 1000, counted: 1 }),
    R('a', NOW - 995, { server: 'reader', part: 'ahead', fresh: 900, read_ms: 3000 }),
    L({ at: NOW - 500, turn: 'b', stage: 'steps', bench: true, parts: { model_id: 'x', first_out_ms: 1 } }),
  ];
  const { models, target } = turnBreakdown(lines, NOW);
  assert.equal(models.length, 1, 'bench turns are left out');
  const m = models[0];
  assert.equal(m.name, 'Syrinx r24');
  assert.deepEqual(m.parts, { sending: 100, hub: 200, reading: 1000, writing: 100, voice: 100 });
  assert.equal(m.first_ms, 1600);
  assert.equal(m.write_per_s, 30);
  assert.equal(m.read_per_s, Math.round(1300 / 4), 'read ahead counts for speed, not for the turn\'s reading');
  assert.equal(target.write_per_s, 30);
});

test('a model tried before a switch: lines answered and their average first word (board 1132)', () => {
  assert.deepEqual(trialResult([800, null, 1200], 3), { answered: 2, of: 3, avg_ms: 1000 });
  assert.deepEqual(trialResult([null, null], 2), { answered: 0, of: 2, avg_ms: null });
  assert.ok(TRY_LINES.length >= 3 && TRY_LINES.every((l) => typeof l === 'string' && l.endsWith('?') || l.endsWith('.')));
});

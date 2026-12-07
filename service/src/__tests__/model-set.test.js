// node --test service/src/__tests__/model-set.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModelSet, pickSet, wanted, settingsForModels, translatorModels, translatorPairs, translatorFileUrl, speechModels, speechFileUrl, ownModelUrl, backupModel } from '../model-set.js';

const set = loadModelSet();
const ALL = set.models.map((m) => m.name);

test('the list is whole: every model has a role, a size, a licence and a place to come from', () => {
  assert.ok(set.ollama.installer.startsWith('https://ollama.com/'));
  for (const m of set.models) {
    assert.ok(m.role && m.name && m.what && m.licence, m.name);
    assert.ok(m.gb > 0 && m.gb < 20, m.name);
    assert.ok(['ollama', 'own'].includes(m.from), m.name);
    if (m.from === 'own') assert.ok(m.file.endsWith('.gguf'), m.name);
    if (m.from === 'own') assert.equal(m.download.file, m.file, m.name);
    assert.doesNotMatch(m.licence, /non.?commercial|research only/i, m.name);
  }
  assert.equal(new Set(set.models.map((m) => m.role)).size, set.models.length);
});

test('a 16 GB computer gets the light set, 32 GB the full one', () => {
  assert.equal(pickSet(15.8), 'light');
  assert.equal(pickSet(23.9), 'light');
  assert.equal(pickSet(24), 'full');
  assert.equal(pickSet(31.7), 'full');
  // The hub's text models on every computer: one model answers questions, runs the jobs and sorts.
  const light = wanted(set, 'light').map((m) => m.role);
  assert.deepEqual(light, ['memory', 'talk', 'questions', 'photos']);
  assert.deepEqual(wanted(set, 'full').map((m) => m.role), light);
  const gb = (s) => wanted(set, s).reduce((n, m) => n + m.gb, 0);
  assert.ok(gb('light') < 10);
  const speechGb = (s) => speechModels(set, s).reduce((n, m) => n + m.gb, 0);
  assert.ok(speechGb('full') > speechGb('light'));
});

test('with every model here, PAN is pointed at each one', () => {
  const { set: s, missing, voice } = settingsForModels(set, ALL);
  assert.equal(voice, true);
  assert.deepEqual(missing, []);
  assert.equal(s.ollama_url, 'http://127.0.0.1:11434');
  assert.equal(s.voice_student_model, 'reader:syrinx-lfm-r24:latest');
  assert.equal(s.voice_world_model, 'ollama:pan-gemma-r4:latest');
  assert.equal(s.voice_world_questions, 'cloud');
  assert.equal(s.voice_hub_paths, 'all');
  assert.equal(s.hub_model_server, 'on');
  assert.equal('model_server_exe' in s, false);
  assert.equal(s.ai_model, 'ollama:pan-gemma-r4:latest');
  assert.deepEqual(JSON.parse(s.ai_fallback_chain_voice), ['ollama:pan-gemma-r4:latest']);
  assert.deepEqual(JSON.parse(s.job_models), { 'smart-steward': 'ollama:pan-gemma-r4:latest' });
  assert.equal(s.routing_local_model, 'pan-gemma-r4:latest');
  assert.equal(s.guardian_model, 'pan-gemma-r4:latest');
  assert.equal(s.embedding_model, 'qwen3-embedding:0.6b');
  assert.equal(s.embedding_dim, '1024');
  assert.equal(s.photo_reader, 'moondream:latest');
});

test('without the own models the stock Gemma stands in for every job of the questions model', () => {
  const { set: s, missing, voice } = settingsForModels(set, ['gemma4:e2b', 'qwen3-embedding:0.6b', 'moondream:latest']);
  assert.equal(voice, false);
  assert.deepEqual(missing, ['talk']);
  assert.equal(s.voice_world_model, 'ollama:gemma4:e2b');
  assert.equal(s.ai_model, 'ollama:gemma4:e2b');
  assert.equal(s.routing_local_model, 'gemma4:e2b');
  assert.equal(s.sensitivity_model, 'gemma4:e2b');
  assert.equal(s.hub_model_server, 'on');
});

test('the llama.cpp server Setup put here runs the reader and the hub model', () => {
  const exe = 'X:/install/llama/llama-server.exe';
  assert.equal(settingsForModels(set, ALL, {}, { serverExe: exe }).set.model_server_exe, exe);
  assert.equal('model_server_exe' in settingsForModels(set, ALL, { model_server_exe: 'Y:/own/llama-server.exe' }, { serverExe: exe }).set, false);
});

test('the backup model is the questions model when the list has no backup of its own', () => {
  assert.equal(backupModel(set).name, 'pan-gemma-r4:latest');
  assert.equal(backupModel({ models: [{ role: 'backup', name: 'b' }, { role: 'questions', name: 'q' }] }).name, 'b');
  assert.equal(backupModel({ models: [] }), null);
});

test('the own models have no public download until the placeholders are filled in', () => {
  for (const m of set.models.filter((x) => x.from === 'own')) {
    assert.equal(ownModelUrl(m), null, m.name);
  }
  const real = { file: 'x.gguf', download: { repo: 'someone/x', rev: 'a'.repeat(40), file: 'x.gguf', sha256: 'b'.repeat(64) } };
  assert.equal(ownModelUrl(real), `https://huggingface.co/someone/x/resolve/${'a'.repeat(40)}/x.gguf`);
});

test('nothing is pointed at a model that is not here', () => {
  const { set: s, missing, voice } = settingsForModels(set, ['qwen3-embedding:0.6b']);
  assert.equal(voice, false);
  assert.deepEqual(Object.keys(s).sort(), ['embedding_dim', 'embedding_model', 'ollama_url']);
  assert.deepEqual(missing.sort(), ['backup', 'photos', 'questions', 'sorting', 'talk']);
  assert.deepEqual(settingsForModels(set, []).set, {});
});

test('without PAN own tuned Gemma, the stock Gemma answers questions', () => {
  const { set: s } = settingsForModels(set, ['gemma4:e2b']);
  assert.equal(s.voice_world_model, 'ollama:gemma4:e2b');
});

test('what a person already chose stays', () => {
  const { set: s } = settingsForModels(set, ALL, { ai_model: 'ollama:something-else', voice_student_model: '""', embedding_model: '' });
  assert.equal('ai_model' in s, false);
  assert.equal(s.voice_student_model, 'reader:syrinx-lfm-r24:latest');
  assert.equal(s.embedding_model, 'qwen3-embedding:0.6b');
});

test('Ollama names with and without a tag match', () => {
  const { set: s } = settingsForModels(set, ['moondream', 'SYRINX-LFM-R24:latest']);
  assert.equal(s.photo_reader, 'moondream:latest');
  assert.equal(s.voice_student_model, 'reader:syrinx-lfm-r24:latest');
});

test('the stand in gives way when PAN own Gemma arrives, a person own choice does not', () => {
  const was = settingsForModels(set, ['gemma4:e2b']).set;
  const now = settingsForModels(set, ALL, was).set;
  assert.equal(now.voice_world_model, 'ollama:pan-gemma-r4:latest');
  assert.equal(now.ai_model, 'ollama:pan-gemma-r4:latest');
  assert.equal(now.guardian_model, 'pan-gemma-r4:latest');
  assert.deepEqual(JSON.parse(now.job_models), { 'smart-steward': 'ollama:pan-gemma-r4:latest' });
  assert.equal('hub_model_server' in now, false);
  assert.equal('voice_world_model' in settingsForModels(set, ALL, { voice_world_model: 'ollama:their-own:1b' }).set, false);
  assert.equal('ai_model' in settingsForModels(set, ALL, { ai_model: 'ollama:their-own:1b' }).set, false);
  assert.equal('voice_world_model' in settingsForModels(set, ['gemma4:e2b'], { voice_world_model: 'ollama:gemma4:e2b' }).set, false);
});

test('the translator: one small model on a light computer, both on a full one, every file pinned', () => {
  assert.deepEqual(translatorModels(set, 'light').map((m) => m.name), ['m2m100-418m-ct2-int8']);
  assert.deepEqual(translatorModels(set, 'full').map((m) => m.name), ['m2m100-418m-ct2-int8', 'madlad400-3b-mt-ct2-int8']);
  for (const m of set.translator.models) {
    assert.match(m.rev, /^[0-9a-f]{40}$/, m.name);
    assert.doesNotMatch(m.licence, /non.?commercial|research only/i, m.name);
    const bin = m.files.find((f) => f.name === 'model.bin');
    assert.match(bin.sha256, /^[0-9a-f]{64}$/, m.name);
    assert.equal(translatorFileUrl(m, bin), `https://huggingface.co/${m.repo}/resolve/${m.rev}/model.bin`);
    for (const f of m.files) assert.ok(f.size > 0 && !f.name.includes('/') && !f.name.includes('..'), f.name);
  }
  for (const os of ['windows', 'linux']) {
    assert.ok(set.translator.uv[os].url.startsWith('https://github.com/astral-sh/uv/releases/download/'));
    assert.match(set.translator.uv[os].sha256, /^[0-9a-f]{64}$/);
  }
  for (const pkg of set.translator.packages) assert.match(pkg, /^[a-z0-9]+==[0-9.]+$/);
});

test('the quickmt pairs: pinned like the translator models, credited', () => {
  assert.deepEqual(translatorPairs(set, 'light').map((m) => m.name).sort(), ['quickmt-el-en', 'quickmt-en-el', 'quickmt-en-ja', 'quickmt-ja-en']);
  for (const m of set.translator.pairs) {
    assert.match(m.name, /^quickmt-[a-z]+-[a-z]+$/);
    assert.equal(m.repo, `quickmt/${m.name}`);
    assert.match(m.rev, /^[0-9a-f]{40}$/, m.name);
    assert.match(m.licence, /CC-BY-4\.0/);
    for (const need of ['model.bin', 'src.spm.model', 'tgt.spm.model', 'config.json']) assert.ok(m.files.some((f) => f.name === need), `${m.name} ${need}`);
    assert.match(m.files.find((f) => f.name === 'model.bin').sha256, /^[0-9a-f]{64}$/, m.name);
  }
});

test('speech: English and the speaker model on every computer, the other ears on a full one, every big file pinned', () => {
  assert.deepEqual(speechModels(set, 'light').map((m) => m.name).sort(), ['campplus', 'parakeet-tdt-0.6b-v2-int8']);
  assert.deepEqual(speechModels(set, 'full').map((m) => m.name).sort(),
    ['campplus', 'parakeet-tdt-0.6b-v2-int8', 'parakeet-tdt-0.6b-v3-int8', 'sense-voice-zh-en-ja-ko-yue-int8', 'whisper-turbo-int8']);
  for (const m of set.speech.models) {
    assert.doesNotMatch(m.licence, /non.?commercial|research only/i, m.name);
    if (m.repo) assert.match(m.rev, /^[0-9a-f]{40}$/, m.name);
    for (const f of m.files) {
      assert.ok(f.size > 0 && !f.name.includes('/') && !f.name.includes('..'), f.name);
      if (f.size > 5e6) assert.match(f.sha256, /^[0-9a-f]{64}$/, f.name);
      assert.ok(speechFileUrl(m, f).startsWith('https://'), f.name);
    }
  }
  // The licence that is not an open one waits for the owner's yes and stays off light computers.
  for (const m of set.speech.models.filter((x) => x.needsOwnerOk)) assert.deepEqual(m.sets, ['full'], m.name);
  const v2 = set.speech.models.find((m) => m.name === 'parakeet-tdt-0.6b-v2-int8');
  assert.equal(speechFileUrl(v2, v2.files[0]), `https://huggingface.co/${v2.repo}/resolve/${v2.rev}/encoder.int8.onnx`);
});

test('llama.cpp: one pinned build for each system', () => {
  for (const os of ['windows', 'linux']) {
    assert.ok(set.llama[os].url.startsWith(`https://github.com/ggml-org/llama.cpp/releases/download/${set.llama.version}/`), os);
    assert.match(set.llama[os].sha256, /^[0-9a-f]{64}$/, os);
  }
  assert.match(set.llama.licence, /^MIT/);
});

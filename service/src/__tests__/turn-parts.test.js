// A turn's time in parts: hub, model, which model answered (turn-parts.js).
// Usage: node service/src/__tests__/turn-parts.test.js
import assert from 'assert/strict';
import { turnParts, noteAnswer, answeredBy, modelName, tierOf, tierLabel, whereItRan, NO_MODEL } from '../turn-parts.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

// A voice model turn (Nov 28, Pixel, 7.9 s).
t('voice model turn', () => {
  const steps = [['turn_opened', 0, 0], ['voice_id', 175, 175], ['hub_hears_again', 1330, 1155], ['same_line_check', 1335, 5],
    ['echo_and_call_checks', 1335, 0], ['rules_before_model', 1365, 30], ['memory_recall', 1365, 0], ['tool_blocks', 1551, 186],
    ['projects_check', 3021, 1470], ['voice_prompt_built', 3021, 0], ['voice_model_first_words', 4946, 1925], ['reply_done', 7864, 2918]];
  const p = turnParts(steps, { model: 'reader:syrinx-lfm-r24:latest' });
  assert.equal(p.hub_ms, 3021);
  assert.equal(p.hear_ms, 1155);
  assert.equal(p.checks_ms, 1866);
  assert.equal(p.model_whole_ms, 7864 - 3021);
  assert.equal(p.model, 'Syrinx, the voice model');
  assert.match(p.why, /voice model answered/);
  assert.equal(p.tier, 'hub');
  assert.equal(p.model_tier_label, 'Hub: Syrinx, the voice model');
});

// The voice model gave up, the backup answered (Nov 28, 16.8 s).
t('backup turn', () => {
  const steps = [['turn_opened', 1, 1], ['voice_id', 91, 90], ['hub_hears_again', 888, 797], ['same_line_check', 894, 6],
    ['echo_and_call_checks', 894, 0], ['rules_before_model', 920, 26], ['memory_recall', 921, 1], ['tool_blocks', 923, 2],
    ['projects_check', 925, 2], ['voice_prompt_built', 925, 0], ['voice_model_gave_up', 7453, 6528],
    ['full_prompt_built', 9308, 1855], ['first_words_sent', 16785, 7477], ['reply_done', 16785, 0]];
  const p = turnParts(steps, { model: 'reader:syrinx-lfm-r24:latest', path: 'cloud_fallback' }, 'anthropic:claude-haiku-5-5');
  assert.equal(p.hub_ms, 925 + 1855);
  assert.equal(p.first_out_ms, 16785);
  assert.equal(p.model_first_ms, 16785 - 2780);
  assert.equal(p.model, 'Claude Haiku 5.5');
  assert.match(p.why, /missed its time/);
  assert.equal(p.tier, 'cloud');
  assert.equal(p.model_tier_label, 'Cloud: Claude Haiku 5.5');
});

t('world path names the bigger model', () => {
  const p = turnParts([['turn_opened', 0, 0], ['rules_before_model', 10, 10], ['world_lookup', 60, 50], ['first_words_sent', 1600, 1540], ['reply_done', 3000, 1400]],
    { path: 'world' }, 'ollama:pan-gemma-r4:latest');
  assert.equal(p.hub_ms, 60);
  assert.equal(p.model_first_ms, 1540);
  assert.equal(p.model, 'Gemma, tuned (on your computer)');
  assert.match(p.why, /needs knowledge/);
  assert.equal(p.tier, 'hub');
  assert.equal(p.model_tier_label, 'Hub: Gemma, tuned');
});

t('every kind of model id gets its tier', () => {
  const cases = {
    'ollama:pan-gemma-r4:latest': 'hub', 'reader:syrinx-lfm-r24:latest': 'hub', 'pan-phi-r3:latest': 'hub', 'qwen3:4b': 'hub',
    'anthropic:claude-haiku-5-5': 'cloud', 'claude-sonnet-5-5': 'cloud', 'sdk:claude-opus': 'cloud', 'cli:codex': 'cloud',
    'cli:agy': 'cloud', 'openrouter:some/model': 'cloud', 'gemini:gemini-3.5-flash-lite': 'cloud', 'cerebras:qwen-3-235b': 'cloud',
    'groq:llama-4': 'cloud', 'some-outside-model': 'cloud', 'phone:gemini-nano': 'phone',
  };
  for (const [id, tier] of Object.entries(cases)) assert.equal(tierOf(id), tier, id);
  assert.equal(tierOf(''), null);
  assert.equal(tierLabel('cli:codex'), 'Cloud: Codex');
  assert.equal(tierLabel('ollama:granite4:latest'), 'Hub: Granite');
  assert.equal(tierLabel('cerebras:qwen-3-235b'), 'Cloud: qwen-3-235b');
});

t('the clock path is code on the hub, even after a model was asked', () => {
  const steps = [['turn_opened', 0, 0], ['rules_before_model', 20, 20], ['first_words_sent', 40, 20], ['reply_done', 41, 1]];
  const p = turnParts(steps, { path: 'clock' }, 'ollama:pan-gemma-r4:latest');
  assert.equal(p.tier, 'hub');
  assert.equal(p.model, NO_MODEL);
  assert.equal(p.model, 'No model: worked out by code');
  assert.equal(p.model_id, undefined);
  assert.match(p.model_tier_label, /^Hub: no model/);
  assert.match(p.why, /clock/);
  for (const path of ['project_list', 'navigate', 'look_source']) {
    const q = turnParts(steps, { path });
    assert.equal(q.tier, 'hub', path);
    assert.equal(q.model, NO_MODEL, path);
    assert.ok(q.why, path);
  }
});

t('a turn the phone answered on its own', () => {
  const p = turnParts([['turn_opened', 0, 0]], { path: 'phone' });
  assert.equal(p.tier, 'phone');
  assert.match(p.model_tier_label, /^Phone/);
  assert.match(p.why, /phone answered/);
  assert.equal(whereItRan(null, 'phone:gemini-nano').tier, 'phone');
});

t('a turn with no model and no path still says where and why', () => {
  const p = turnParts([['turn_opened', 0, 0], ['reply_done', 5, 5]], {});
  assert.equal(p.tier, 'hub');
  assert.equal(p.model_tier_label, 'Hub: no model');
  assert.ok(p.why);
});

t('the last model to answer wins', () => {
  noteAnswer('tx', 'reader:syrinx-lfm-r24:latest');
  noteAnswer('tx', 'anthropic:claude-haiku-5-5');
  assert.equal(answeredBy('tx'), 'anthropic:claude-haiku-5-5');
  assert.equal(answeredBy('none'), null);
});

t('no steps, no parts', () => { assert.equal(turnParts([], {}), null); assert.equal(modelName('cli:codex'), 'Codex'); });

console.log(`${n} passed`);

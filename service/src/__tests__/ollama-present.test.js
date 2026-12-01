// A model that is not installed answers with the main model; pictures with the photo reader.
// Usage: node service/src/__tests__/ollama-present.test.js
const assert = (await import('node:assert/strict')).default;
const { presentModel, _resetPresent } = await import('../ollama-present.js');

let failed = 0;
async function test(name, fn) { try { _resetPresent(); await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }
const tags = (...names) => async () => ({ ok: true, json: async () => ({ models: names.map((name) => ({ name })) }) });
const down = async () => { throw new Error('refused'); };
const U = 'http://127.0.0.1:11434';
const opts = (f) => ({ fetchImpl: f, main: 'pan-gemma-r4:latest', photo: 'moondream:latest' });

await test('installed: kept', async () => {
  assert.equal(await presentModel(U, 'pan-gemma-r4', opts(tags('pan-gemma-r4:latest', 'moondream:latest'))), 'pan-gemma-r4');
});
await test('retired text model: the main model', async () => {
  assert.equal(await presentModel(U, 'gemma4:e4b', opts(tags('pan-gemma-r4:latest', 'moondream:latest'))), 'pan-gemma-r4:latest');
});
await test('retired picture model: the photo reader', async () => {
  assert.equal(await presentModel(U, 'gemma4:e2b', { ...opts(tags('pan-gemma-r4:latest', 'moondream:latest')), vision: true }), 'moondream:latest');
});
await test('embedding model never swapped', async () => {
  assert.equal(await presentModel(U, 'qwen3-embedding:0.6b', opts(tags('pan-gemma-r4:latest'))), 'qwen3-embedding:0.6b');
});
await test('Ollama not answering: kept', async () => {
  assert.equal(await presentModel(U, 'gemma4:e4b', opts(down)), 'gemma4:e4b');
});
await test('stand in not installed either: kept', async () => {
  assert.equal(await presentModel(U, 'gemma4:e4b', opts(tags('moondream:latest'))), 'gemma4:e4b');
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

// Board 1354: a missing model is said plainly. node service/src/__tests__/llm-error-line.test.js
import assert from 'node:assert/strict';
const { llmErrorLine } = await import('../router.js');
assert.match(llmErrorLine(`Ollama 404: {"error":"model 'pan-gemma-r4:latest' not found"}`), /voice model isn't on this computer/);
assert.match(llmErrorLine('fetch failed'), /model server isn't running/);
assert.match(llmErrorLine('something else'), /ran into a problem/);
console.log('llm-error-line ok');
process.exit(0);

// Dec 8: a web page his smart model read on a turn is outside text, so acts that change something wait for his yes.
// Standalone: node service/src/__tests__/web-outside.test.js
import assert from 'node:assert/strict';
import { noteToolUse, toolsUsedIn } from '../smart-ready.js';
import { gateFor } from '../smart-tools.js';
noteToolUse('t-web', 'WebFetch', { url: 'https://example.org/page' });
assert.deepEqual(toolsUsedIn('t-web'), [{ tool: 'WebFetch', what: 'https://example.org/page' }]);
assert.equal(typeof globalThis.__panToolsUsedIn, 'function');
const rec = { turn_id: 't-web', device_id: 'pixel-test', text: 'turn the theater on', voice_his: true };
gateFor(rec, { intent: 'smart_tool', what: 'switch the theater plug on' });
assert.equal(rec.outside, true, 'marked as outside text after a page read');
assert.ok(rec.outsideFrom.includes('web'));
const plain = { turn_id: 't-none', device_id: 'pixel-test', text: 'turn the theater on', voice_his: true };
gateFor(plain, { intent: 'smart_tool', what: 'switch the theater plug on' });
assert.ok(!plain.outside, 'no web read: not marked');
console.log('web-outside ok');

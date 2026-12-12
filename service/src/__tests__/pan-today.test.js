// Board 1281: the sheet of what ΠAN does today, from live state (pan-today.js).
// Standalone: node service/src/__tests__/pan-today.test.js
import assert from 'node:assert/strict';
import { sheetFrom } from '../pan-today.js';
const a = sheetFrom({ phones: ['Pixel 10 Pro'], computers: ['Mint'], web: true, home: 'lights by voice.', keepOthers: true, smart: 'claude-sonnet-5-5' });
assert.match(a, /On now for: Pixel 10 Pro/);
assert.match(a, /taking commands now: Mint/);
assert.match(a, /removes every copy/);
assert.match(a, /Keep nothing of other people" stops that/);
assert.match(a, /searches the web/);
assert.match(a, /claude-sonnet-5-5/);
const b = sheetFrom({ phones: [], computers: [], web: false, keepOthers: false });
assert.match(b, /No phone has ΠAN's screen control on/);
assert.match(b, /None is on and taking commands/);
assert.match(b, /neither their sound nor their words/);
assert.match(b, /web search is off/);
assert.ok(!/His computers/.test(sheetFrom({})), 'no computer line when the list could not be read');
assert.ok(a.length > 400, 'long enough to be sent once per kept program');
console.log('pan-today ok');

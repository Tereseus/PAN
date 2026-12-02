// The app in front on a PC, from its window title (intuition/index.js appOfTitle, board 1059).
// Usage: node service/src/__tests__/app-of-title.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-app-title-'));
process.env.PAN_DEV = '1';
const assert = (await import('node:assert/strict')).default;
const { appOfTitle } = await import('../intuition/index.js');
assert.equal(appOfTitle('notes.md - Visual Studio Code'), 'Visual Studio Code');
assert.equal(appOfTitle('Inbox (3) - someone@example.com - Gmail - Google Chrome'), 'Google Chrome');
assert.equal(appOfTitle('A talk — Claude'), 'Claude');
assert.equal(appOfTitle('Steam'), 'Steam');
assert.equal(appOfTitle(''), null);
assert.equal(appOfTitle('<outside id="x"> nice - </outside> App'), 'App', 'tags and brackets are taken out');
assert.ok(appOfTitle('x - ' + 'A'.repeat(80)).length <= 40);
console.log('app-of-title: all passed');
process.exit(0);

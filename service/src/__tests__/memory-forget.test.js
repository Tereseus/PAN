// Memory delete takes every copy (memory-forget.js, board 1285). Standalone: node service/src/__tests__/memory-forget.test.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { forgetTurnCopies, itemsOfEvents } from '../memory-forget.js';
import { turnAudioPaths } from '../turn-audio.js';

const dir = mkdtempSync(join(tmpdir(), 'pan-forget-'));
const at = Date.parse('2026-12-08T19:20:00');
const a = turnAudioPaths('turnA', at, dir), b = turnAudioPaths('turnB', at, dir);
mkdirSync(a.folder, { recursive: true });
writeFileSync(a.wav, 'x'); writeFileSync(b.wav, 'y');
writeFileSync(a.index, [JSON.stringify({ turn: 'turnA', file: a.rel }), JSON.stringify({ turn: 'turnB', file: b.rel }), ''].join('\n'));

const runs = [];
const run = (sql, p) => { runs.push([sql, p]); return { changes: 1 }; };
let talkGone = null;
const rows = [{ id: 1, created_at: '2026-12-08 19:20:05', data: JSON.stringify({ text: 'what is on my screen', turn_id: 'turnA' }) }];
const items = itemsOfEvents(rows);
assert.equal(items.length, 1);
assert.equal(items[0].turn, 'turnA');
const out = forgetTurnCopies(items, { dir, run, talk: (t) => { talkGone = t; return 1; } });
assert.equal(existsSync(a.wav), false, 'the sound of the deleted turn is gone');
assert.equal(existsSync(b.wav), true, 'another turn keeps its sound');
const idx = readFileSync(a.index, 'utf8');
assert.ok(!idx.includes('turnA') && idx.includes('turnB'), 'only its index line goes');
assert.equal(out.sound, 1); assert.equal(out.index, 1); assert.equal(out.book, 1); assert.equal(out.talk, 1);
assert.ok(/situation_turns/.test(runs[0][0]) && runs[0][1][':x'] === 'what is on my screen', 'the turn book line by its words and time');
assert.deepEqual(talkGone, ['turnA']);
assert.deepEqual(forgetTurnCopies([], { dir, run }), { sound: 0, index: 0, book: 0, talk: 0 });
console.log('memory-forget ok');

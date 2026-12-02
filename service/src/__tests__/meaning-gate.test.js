// The labelled-line vectors are kept on disk as raw floats (meaning-gate.js, Dec 2), the first JSON
// form still reads, and a set from two files is prepared from the cache with nothing to embed.
// Usage: node service/src/__tests__/meaning-gate.test.js
import { mkdtempSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
const dir = mkdtempSync(join(tmpdir(), 'pan-meaning-'));
process.env.PAN_DATA_DIR = dir;
const assert = (await import('node:assert/strict')).default;
const { readVectors, writeVectors, labelSet } = await import('../meaning-gate.js');
const { EMBED_MODEL } = await import('../memory/embeddings.js');

let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await test('raw floats round trip, and a line no longer in the files is dropped', () => {
  const cache = new Map([['a', Float32Array.from([1, 0.5, -2])], ['b', Float32Array.from([0, 3, 0.25])], ['gone', Float32Array.from([9, 9, 9])]]);
  writeVectors('t1', cache, [{ t: 'a' }, { t: 'b' }]);
  assert.ok(existsSync(join(dir, 't1-vectors.bin')));
  const back = readVectors('t1');
  assert.deepEqual([...back.keys()], ['a', 'b']);
  assert.deepEqual(Array.from(back.get('b')), [0, 3, 0.25]);
});

await test('the first JSON form still reads', () => {
  writeFileSync(join(dir, 't2-vectors.json'), JSON.stringify({ model: EMBED_MODEL, v: { x: [1, 2] } }));
  assert.deepEqual(Array.from(readVectors('t2').get('x')), [1, 2]);
});

await test('another embedder\'s vectors are not used', () => {
  writeFileSync(join(dir, 't3-vectors.json'), JSON.stringify({ model: 'other-model', v: { x: [1, 2] } }));
  assert.equal(readVectors('t3').size, 0);
});

await test('two files make one set; a class not asked for is skipped', async () => {
  const f1 = join(dir, 'l1.json'), f2 = join(dir, 'l2.json');
  writeFileSync(f1, JSON.stringify({ lines: { en: { crisis: ['c1'], other: ['o1'] } } }));
  writeFileSync(f2, JSON.stringify({ lines: { more: { other: ['o2'], skipme: ['s1'] } } }));
  writeVectors('t4', new Map([['c1', Float32Array.from([1, 0])], ['o1', Float32Array.from([0, 1])], ['o2', Float32Array.from([0.5, 0.5])]]),
    [{ t: 'c1' }, { t: 'o1' }, { t: 'o2' }]);
  const set = labelSet('t4', [f1, f2], { crisis: 'crisis', other: 'other' });
  assert.equal(await set.prepare(), true);
  assert.deepEqual(set.refs().map((r) => r.cls), ['crisis', 'other', 'other']);
});

console.log(failed ? `meaning-gate: ${failed} failed` : 'meaning-gate: all passed');
process.exit(failed ? 1 : 0);

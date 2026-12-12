// The turn's sound streamed up while he talks (audio-stream.js, board 1193): order, gaps, expiry,
// the size caps, the early hearing and the fallback. Runs standalone, no server needed.
// Usage: node service/src/__tests__/audio-stream.test.js

import { audioStreams, ulawToPcm16 } from '../audio-stream.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}: ${err.message}`); }
}
function eq(a, b, what) {
  if (a !== b) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

// A fake clock and timers, so expiry and the idle wait run without waiting.
function world(opts = {}) {
  let t = 1_000_000;
  let timers = [];
  const heard = [];
  const store = audioStreams({
    transcribe: async (pcm) => { heard.push(pcm.length); return `words ${pcm.length}`; },
    now: () => t,
    timers: {
      set: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
      clear: (x) => { timers = timers.filter((y) => y !== x); },
    },
    ...opts,
  });
  const advance = async (ms) => {
    t += ms;
    for (;;) {
      const due = timers.filter((x) => x.at <= t);
      if (!due.length) break;
      timers = timers.filter((x) => x.at > t);
      for (const x of due) x.fn();
      await Promise.resolve();
    }
  };
  return { store, heard, advance, tick: () => new Promise((r) => setImmediate(r)) };
}
const piece = (n, fill = 1) => { const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(fill, i * 2); return b; };
const D = 'phone-a';

console.log('audio-stream');

await test('pieces out of order come back in order', async () => {
  const { store } = world();
  store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(2, 2) });
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(2, 1) });
  store.addChunk({ device: D, id: 's1', seq: 2, pcm: piece(2, 3) });
  const got = await store.take({ device: D, id: 's1', count: 3, waitMs: 0 });
  eq(got.pcm.length, 12, 'bytes');
  eq([0, 1, 2, 3, 4, 5].map((i) => got.pcm.readInt16LE(i * 2)).join(','), '1,1,2,2,3,3', 'order');
});

await test('a piece sent twice counts once', async () => {
  const { store } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  const r = store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  eq(r.have, 1, 'have');
  eq(store.stats().bytes, 8, 'bytes');
});

await test('a missing piece: the turn is told, so the phone sends its own sound', async () => {
  const { store } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  store.addChunk({ device: D, id: 's1', seq: 2, pcm: piece(4) });
  const got = await store.take({ device: D, id: 's1', count: 3, waitMs: 0 });
  eq(got.error, 'missing', 'error');
  eq(got.have, 1, 'whole up to the gap');
});

await test('a piece still on its way is waited for', async () => {
  const { store } = world({ now: () => Date.now(), timers: undefined });
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  setTimeout(() => store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(4) }), 30);
  const got = await store.take({ device: D, id: 's1', count: 2, waitMs: 500 });
  eq(got.pcm?.length, 16, 'bytes');
});

await test('an unknown stream (a hub restart) is a fallback', async () => {
  const { store } = world();
  const got = await store.take({ device: D, id: 'never', count: 2, waitMs: 0 });
  eq(got.error, 'unknown', 'error');
});

await test('another device cannot take the stream', async () => {
  const { store } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  const got = await store.take({ device: 'phone-b', id: 's1', count: 1, waitMs: 0 });
  eq(got.error, 'unknown', 'error');
});

await test('a stream goes 60 s after its last piece', async () => {
  const { store, advance } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  await advance(59_000);
  store.sweep();
  eq(store.stats().streams, 1, 'still there at 59 s');
  await advance(2_000);
  store.sweep();
  eq(store.stats().streams, 0, 'gone at 61 s');
  eq(store.stats().bytes, 0, 'bytes freed');
  eq((await store.take({ device: D, id: 's1', count: 1, waitMs: 0 })).error, 'unknown', 'take after expiry');
});

await test('one stream over its cap is dropped and the turn falls back', async () => {
  const { store } = world({ maxStreamBytes: 20 });
  eq(store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(8) }).ok, true, 'first fits');
  const r = store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(8) });
  eq(r.error, 'too_big', 'second over');
  eq(store.stats().bytes, 0, 'nothing kept');
  eq(store.addChunk({ device: D, id: 's1', seq: 2, pcm: piece(1) }).error, 'too_big', 'later pieces refused');
  eq((await store.take({ device: D, id: 's1', count: 3, waitMs: 0 })).error, 'too_big', 'turn told');
});

await test('over the cap for all streams, the oldest goes first', async () => {
  const { store, advance } = world({ maxTotalBytes: 40 });
  store.addChunk({ device: D, id: 'old', seq: 0, pcm: piece(8) });
  await advance(10);
  store.addChunk({ device: D, id: 'mid', seq: 0, pcm: piece(8) });
  await advance(10);
  store.addChunk({ device: D, id: 'new', seq: 0, pcm: piece(8) });
  eq(store.stats().streams, 2, 'one dropped');
  eq((await store.take({ device: D, id: 'old', count: 1, waitMs: 0 })).error, 'unknown', 'oldest gone');
  eq((await store.take({ device: D, id: 'new', count: 1, waitMs: 0 })).pcm.length, 16, 'newest kept');
});

await test('a tail piece starts the hearing, and the turn waits on that same one', async () => {
  const { store, heard, tick } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(10) });
  store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(10), tail: true });
  await tick();
  eq(heard.length, 1, 'heard once at the tail');
  const got = await store.take({ device: D, id: 's1', count: 2, waitMs: 0 });
  eq(got.early, true, 'early');
  eq(await got.hear(), 'words 40', 'text');
  await tick();
  eq(heard.length, 1, 'never heard twice');
});

await test('a tail before a missing piece waits for it', async () => {
  const { store, heard, tick } = world();
  store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(10), tail: true });
  await tick();
  eq(heard.length, 0, 'not whole yet');
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(10) });
  await tick();
  eq(heard.length, 1, 'heard once whole');
});

await test('sound after the tail makes the hearing stale; the next tail hears it all', async () => {
  const { store, heard, tick } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(10), tail: true });
  await tick();
  store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(10) });
  store.addChunk({ device: D, id: 's1', seq: 2, pcm: piece(10), tail: true });
  await tick();
  eq(heard.join(','), '20,60', 'two hearings');
  const got = await store.take({ device: D, id: 's1', count: 3, waitMs: 0 });
  eq(got.early, true, 'early');
  eq(await got.hear(), 'words 60', 'the whole line');
});

await test('pieces stopping for 300 ms start the hearing without a tail', async () => {
  const { store, heard, advance, tick } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(10) });
  await advance(200);
  store.addChunk({ device: D, id: 's1', seq: 1, pcm: piece(10) });
  await advance(250);
  await tick();
  eq(heard.length, 0, 'not while pieces keep coming');
  await advance(100);
  await tick();
  eq(heard.length, 1, 'after 300 ms of nothing');
});

await test('no early hearing where it is not wanted; the turn still hears once', async () => {
  const { store, heard, tick } = world({ shouldTranscribe: () => false });
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(10), tail: true });
  await tick();
  eq(heard.length, 0, 'none early');
  const got = await store.take({ device: D, id: 's1', count: 1, waitMs: 0 });
  eq(got.early, false, 'not early');
  eq(await got.hear(), 'words 20', 'heard at the turn');
  eq(heard.length, 1, 'once');
});

await test('a taken stream is gone; a dropped one too', async () => {
  const { store } = world();
  store.addChunk({ device: D, id: 's1', seq: 0, pcm: piece(4) });
  await store.take({ device: D, id: 's1', count: 1, waitMs: 0 });
  eq(store.stats().streams, 0, 'taken');
  store.addChunk({ device: D, id: 's2', seq: 0, pcm: piece(4) });
  eq(store.drop(D, 's2'), true, 'dropped');
  eq(store.stats().bytes, 0, 'bytes');
});

await test('bad ids, numbers and sound are refused', async () => {
  const { store } = world();
  eq(store.addChunk({ device: D, id: '../x', seq: 0, pcm: piece(1) }).error, 'bad_id', 'id');
  eq(store.addChunk({ device: D, id: 's', seq: -1, pcm: piece(1) }).error, 'bad_seq', 'seq');
  eq(store.addChunk({ device: D, id: 's', seq: 0, pcm: Buffer.alloc(3) }).error, 'bad_sound', 'odd bytes');
  eq(store.addChunk({ device: null, id: 's', seq: 0, pcm: piece(1) }).error, 'bad_id', 'no device');
});

await test('mu-law decodes to the same values the old decoder made', async () => {
  const pcm = ulawToPcm16(Buffer.from([0xff, 0x7f, 0x00, 0x80, 0x8f]));
  eq(pcm.readInt16LE(0), 0, '0xff is silence');
  eq(pcm.readInt16LE(4), -32124, '0x00 most negative');
  eq(pcm.readInt16LE(6), 32124, '0x80 most positive');
});

// Board 1336 (car, Dec 8): long talk heard again from its start at every pause.
await test('pauses with little new sound do not hear the line again', async () => {
  const { store, heard, advance, tick } = world({ minNewBytes: 100 });
  store.addChunk({ device: D, id: 'L', seq: 0, pcm: piece(40) });   // 80 bytes
  await advance(300); await tick();
  eq(heard.length, 1, 'first pause hears');
  store.addChunk({ device: D, id: 'L', seq: 1, pcm: piece(10) });   // 20 new bytes
  await advance(300); await tick();
  eq(heard.length, 1, 'a pause after 20 new bytes waits');
  store.addChunk({ device: D, id: 'L', seq: 2, pcm: piece(45) });   // 110 new bytes in all
  await advance(300); await tick();
  eq(heard.length, 2, 'enough new sound hears again');
  store.addChunk({ device: D, id: 'L', seq: 3, pcm: piece(5), tail: true });
  await tick();
  eq(heard.length, 3, "the phone's tail always hears");
});

await test('one early hearing at a time; a pause during it hears the newest sound after', async () => {
  let release;
  const lens = [];
  const { store, tick } = world({ transcribe: (pcm) => { lens.push(pcm.length); return new Promise((r) => { release = () => r('x'); }); } });
  store.addChunk({ device: D, id: 'B', seq: 0, pcm: piece(10), tail: true });
  await tick();
  eq(lens.length, 1, 'tail hears');
  store.addChunk({ device: D, id: 'B', seq: 1, pcm: piece(10), tail: true });
  await tick();
  eq(lens.length, 1, 'a second tail waits for the first hearing');
  release(); await tick(); await tick();
  eq(lens.length, 2, 'then hears once more');
  eq(lens[1], 40, 'with all the sound');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (!failed) console.log('all passed');
process.exit(failed ? 1 : 0);

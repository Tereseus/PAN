// Board 1179: a background call already running gives way to a live turn and starts again.
// Standalone: node service/src/__tests__/hub-llm-yield.test.js
import assert from 'node:assert/strict';
import { backgroundYields } from '../hub-llm.js';

const slowCall = (calls) => async function* (prompt, max, signal) {
  calls.n++;
  for (const w of ['one ', 'two ', 'three']) {
    await new Promise((r, j) => { const t = setTimeout(r, 120); signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; j(e); }, { once: true }); });
    yield w;
  }
};
const collect = async (g) => { const out = []; for await (const p of g) out.push(p); return out; };
// Like waitForQuietVoice: polls until the turn is over or the caller stops.
const quietWait = (busy) => async (signal) => { while (busy() && !signal?.aborted) await new Promise((r) => setTimeout(r, 20)); };

{ // quiet: one call, the whole reply in one piece
  const calls = { n: 0 };
  const out = await collect(backgroundYields('p', 10, null, null, null, { busy: () => false, call: slowCall(calls), wait: async () => {} }));
  assert.deepEqual(out, ['one two three']); assert.equal(calls.n, 1);
}
{ // a turn starts during the first call: it stops, then runs again once quiet
  const calls = { n: 0 }; let busyUntil = Date.now() + 250; const t0 = Date.now();
  const busy = () => calls.n === 1 && Date.now() - t0 > 150 && Date.now() < busyUntil;
  const out = await collect(backgroundYields('p', 10, null, null, null, { busy, call: slowCall(calls), wait: quietWait(busy) }));
  assert.deepEqual(out, ['one two three']); assert.equal(calls.n, 2, 'restarted once');
}
{ // a turn starts during every pass: gives way the allowed number of times, then runs to the end
  const calls = { n: 0, at: 0 }; const inner = slowCall(calls);
  const call = (...a) => { calls.at = Date.now(); return inner(...a); };
  const busy = () => { const d = Date.now() - calls.at; return d > 100 && d < 260; };
  const out = await collect(backgroundYields('p', 10, null, null, null, { busy, call, restarts: 2, wait: quietWait(busy) }));
  assert.deepEqual(out, ['one two three']); assert.equal(calls.n, 3);
}
{ // Dec 9: his turn is already running when the call comes. It waits for quiet and uses no restart
  // on the wait (before, the watch stopped the wait itself and spent all 4 within one turn).
  const calls = { n: 0, at: 0 }; const inner = slowCall(calls);
  const call = (...a) => { calls.at = Date.now(); return inner(...a); };
  const t0 = Date.now(); const busy = () => Date.now() - t0 < 1200;
  const logged = []; const log = console.log; console.log = (m) => { logged.push(String(m)); };
  let out;
  try { out = await collect(backgroundYields('p', 10, null, null, null, { busy, call, wait: quietWait(busy) })); } finally { console.log = log; }
  assert.deepEqual(out, ['one two three']);
  assert.equal(calls.n, 1, 'one call, after the turn');
  assert.ok(calls.at - t0 >= 1200, 'it began only once quiet');
  assert.equal(logged.filter((m) => m.includes('gave way')).length, 0, 'no restart spent on the wait');
}
{ // the wait gave up (MAX_BACKGROUND_WAIT_MS) with the turn still running: runs to the end, no restarts
  const calls = { n: 0 };
  const out = await collect(backgroundYields('p', 10, null, null, null, { busy: () => true, call: slowCall(calls), wait: async () => {} }));
  assert.deepEqual(out, ['one two three']); assert.equal(calls.n, 1);
}
{ // the caller's own stop is not a give-way: it throws
  const calls = { n: 0 }; const ctl = new AbortController(); setTimeout(() => ctl.abort(), 150);
  await assert.rejects(collect(backgroundYields('p', 10, ctl.signal, null, null, { busy: () => false, call: slowCall(calls), wait: async () => {} })));
  assert.equal(calls.n, 1);
}
console.log('hub-llm-yield ok');

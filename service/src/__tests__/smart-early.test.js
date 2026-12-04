// smart-early.js: when the smart model starts beside the voice model, and the read-ahead stream
// (held words come out in order, a stopped stream says nothing, an error comes out of take()).
import assert from 'node:assert/strict';
import { startEarly, readAhead } from '../smart-early.js';

const long = 'what do you think about moving the meeting to friday instead';
const base = { all: true, alone: true, now: true, free: true, text: long };
assert.equal(startEarly(base), true);
assert.equal(startEarly({ ...base, on: false }), false, 'switched off');
assert.equal(startEarly({ ...base, all: false }), false, 'not Send everything');
assert.equal(startEarly({ ...base, alone: false }), false);
assert.equal(startEarly({ ...base, now: false }), false, 'no smart model now');
assert.equal(startEarly({ ...base, free: false }), false, 'kept program busy: no fresh program beside the voice model');
assert.equal(startEarly({ ...base, quiet: true }), false);
assert.equal(startEarly({ ...base, interpreting: true }), false);
assert.equal(startEarly({ ...base, text: 'okay thanks' }), false, 'short talk stays with the voice model');
assert.equal(startEarly({ ...base, text: '金曜日に会議を移すのはどう思いますか' }), true, 'Japanese counted by characters');

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function* slow(parts, gap = 5) { for (const p of parts) { await tick(gap); yield p; } }
const all = async (g) => { let s = ''; for await (const c of g) s += c; return s; };

// Read ahead: the request goes out at once; held pieces then the rest.
let started = false;
const a = readAhead((async function* () { started = true; yield* slow(['a', 'b', 'c']); })());
await tick(1);
assert.equal(started, true, 'starts before anyone reads');
await tick(30);
assert.equal(a.held(), 3);
assert.equal(await all(a.take()), 'abc');

// Taken while still coming.
const b = readAhead(slow(['x', 'y', 'z'], 10));
await tick(15);
assert.equal(await all(b.take()), 'xyz');

// Stopped: the controller aborts, nothing more is held, no error escapes.
const ctl = new AbortController();
let aborted = false;
ctl.signal.addEventListener('abort', () => { aborted = true; });
async function* untilAbort(signal) {
  yield 'one';
  await new Promise((r, j) => signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; j(e); }, { once: true }));
  yield 'never';
}
const c = readAhead(untilAbort(ctl.signal), ctl);
await tick(5);
c.cancel();
await tick(5);
assert.equal(aborted, true);
assert.equal(c.held(), 1);

// An error before any piece comes out of take().
const d = readAhead((async function* () { await tick(2); throw new Error('boom'); })());
await assert.rejects(all(d.take()), /boom/);

console.log('smart-early ok');

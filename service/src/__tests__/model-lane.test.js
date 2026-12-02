// One live model call at a time across turns (model-lane.js, car drive Dec 2).
// Usage: node service/src/__tests__/model-lane.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-lane-'));
process.env.PAN_DEV = '1';
const { enterLane, inLane, _laneHolders, _setLaneWaitMs } = await import('../model-lane.js');
const { benchContext } = await import('../bench-context.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inTurn = (turn, fn) => benchContext.run({ turn, device: 'test' }, fn);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

_setLaneWaitMs(2000);

// Another turn's call waits until the first turn's call is done.
{
  const order = [];
  const a = inTurn('A', async () => { const l = await enterLane(null); order.push('A in'); await sleep(200); order.push('A out'); l.release(); });
  await sleep(20);
  const b = inTurn('B', async () => { const l = await enterLane(null); order.push('B in'); l.release(); return l.waitedMs; });
  const [, waited] = await Promise.all([a, b]);
  ok(order.join(',') === 'A in,A out,B in', `B waited for A: ${order}`);
  ok(waited >= 150, `B waited ${waited} ms`);
}

// Calls of the same turn never wait on each other (a turn cannot wait on itself).
{
  const t0 = Date.now();
  await inTurn('C', async () => {
    const l1 = await enterLane(null);
    const l2 = await enterLane(null);
    ok(Date.now() - t0 < 100, 'same turn did not wait');
    l2.release(); l1.release();
  });
}

// Work outside any turn waits for a turn's call and holds nothing.
{
  let outsideIn = 0;
  const a = inTurn('D', async () => { const l = await enterLane(null); await sleep(150); l.release(); });
  await sleep(20);
  const o = (async () => { const l = await enterLane(null); outsideIn = Date.now(); ok(_laneHolders().size === 0, 'outside holds nothing'); l.release(); })();
  const t = Date.now();
  await Promise.all([a, o]);
  ok(outsideIn - t >= 100, 'outside waited for the turn');
}

// A stream holds the lane until it ends.
{
  async function* slow() { yield 'a'; await sleep(150); yield 'b'; }
  const got = [];
  const a = inTurn('E', async () => { for await (const x of inLane(() => slow(), null)) got.push('E' + x); });
  await sleep(20);
  const b = inTurn('F', async () => { for await (const x of inLane(async function* () { yield 'x'; }, null)) got.push('F' + x); });
  await Promise.all([a, b]);
  ok(got.join(',') === 'Ea,Eb,Fx', `F after E's stream: ${got}`);
  ok(_laneHolders().size === 0, 'released after streams');
}

// The longest wait is a setting: a stuck holder never stops a turn.
{
  _setLaneWaitMs(100);
  const stuck = await inTurn('G', () => enterLane(null));
  const t = Date.now();
  const l = await inTurn('H', () => enterLane(null));
  ok(Date.now() - t < 400 && l.waitedMs >= 90, `H ran after the longest wait (${l.waitedMs} ms)`);
  l.release(); stuck.release();
  _setLaneWaitMs(0);
  const s2 = await inTurn('I', () => enterLane(null));
  const l2 = await inTurn('J', () => enterLane(null));
  ok(l2.waitedMs < 20, 'lane off: no wait');
  s2.release(); l2.release();
}

console.log(`${n} passed`);
process.exit(0);

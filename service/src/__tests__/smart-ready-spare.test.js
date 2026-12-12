// The spare Claude warmed when a line is cut off (smart-ready.js), with a fake Claude program: no real
// Claude is started and nothing of the owner's is read (an empty data folder).
// Usage: node service/src/__tests__/smart-ready-spare.test.js
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-spare-'));
process.env.PAN_NO_SMART_READY = '1';
const { READY, forTests, keep, readyFor, keptFree, setKeepReady, waitsForSpare, streamsFresh } = await import('../smart-ready.js');

const MODEL = 'anthropic:claude-sonnet-5-5';
const CALLER = 'router-smart-more';
const { kept, spare } = forTests.maps();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 1500) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await wait(5); return f(); };

// A fake program: answers the warm-up line after warmMs (null: never; 'die': ends), and keeps every
// other line until the test answers it.
let procs = [], warmMs = 20, spawnOpts = [];
function fakeSpawn(cmd, args, opts) {
  const p = new EventEmitter();
  p.stdout = new EventEmitter(); p.stdout.setEncoding = () => {};
  p.stderr = new EventEmitter();
  p.stdin = new EventEmitter();
  p.lines = []; p.alive = true; p.id = procs.length;
  p.out = (o) => { if (p.alive) p.stdout.emit('data', JSON.stringify(o) + '\n'); };
  p.say = (text) => p.out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  p.end = (text = '') => p.out({ type: 'result', subtype: 'success', is_error: false, result: text, usage: {} });
  p.kill = () => { if (!p.alive) return; p.alive = false; setTimeout(() => p.emit('exit', 0), 0); };
  p.stdin.end = () => {};
  p.stdin.write = (l) => {
    const c = JSON.parse(l).message.content;
    if (/one word: ready/.test(c)) {
      if (warmMs === 'die') p.kill();
      else if (warmMs === 'limit') setTimeout(() => p.out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'limit', usage: {} }), 5);
      else if (warmMs != null) setTimeout(() => p.end('ready'), warmMs);
    } else p.lines.push(c);
  };
  procs.push(p); spawnOpts.push(opts);
  return p;
}
forTests.spawn = fakeSpawn;
const living = () => procs.filter((p) => p.alive);

const saved = { ...READY };
async function fresh(over = {}) {
  Object.assign(READY, saved, over); procs = []; spawnOpts = []; warmMs = 20;
  keep();
  await until(() => keptFree(MODEL));
  assert.equal(procs.length, 1);
  return procs[0];
}
// A keep() asked for a moment ago may still start the next kept program: that is the keeper's work,
// closed here before counting.
afterEach(async () => { forTests.stopAll(); await wait(20); forTests.stopAll(); await wait(10); assert.equal(living().length, 0, 'no program left'); assert.equal(spare.size, 0); });

// A line sent to the kept program: { out, done, ac }.
function line(text, run = readyFor(MODEL, CALLER)) {
  const ac = new AbortController(); const r = { out: '', err: null, ac };
  r.done = (async () => { try { for await (const c of run.ask(text, { signal: ac.signal })) r.out += c; } catch (e) { r.err = e; } })();
  return r;
}
// A line, a few words of its answer, then cut off; the program has not ended it.
async function cutOff(p, text = 'first line') {
  const a = line(text);
  await until(() => p.lines.length === 1 || p.lines.at(-1)?.includes(text));
  p.say('old words ');
  await until(() => a.out);
  a.ac.abort(); await a.done;
  assert.equal(a.err.name, 'AbortError');
  return a;
}

test('a cut-off warms one spare, which answers the next line and then closes', async () => {
  const p = await fresh();
  const a = await cutOff(p);
  assert.equal(spare.size, 1);
  const b = line('second line');                       // asked while the spare still warms
  await until(() => procs[1].lines.length);
  assert.deepEqual(procs[1].lines, ['second line']);
  assert.equal(p.lines.length, 1, 'the cut-off program got nothing more');
  procs[1].say('new answer'); procs[1].end('new answer');
  await b.done;
  assert.equal(b.err, null); assert.equal(b.out, 'new answer'); assert.equal(a.out, 'old words ');
  await until(() => !procs[1].alive);
  assert.equal(living().length, 1, 'only the kept program is left');
  assert.equal(kept.get(MODEL).proc, p, 'the kept program is the same one');
});

test('the cut-off answer never comes out of the next line', async () => {
  const p = await fresh();
  await cutOff(p);
  const b = line('second line');
  await until(() => procs[1].lines.length);
  p.say('LEAK'); p.end('LEAK');
  procs[1].say('clean'); procs[1].end('clean');
  await b.done;
  assert.equal(b.out, 'clean');
  const c = line('third line');                        // back on the kept program
  await until(() => p.lines.length === 2);
  p.say('third'); p.end('third'); await c.done;
  assert.equal(c.out, 'third');
});

test('the kept program is used when it is free first, and the spare closes by itself', async () => {
  const p = await fresh({ SPARE_MS: 120 });
  warmMs = 60;
  await cutOff(p);
  const b = line('second line');
  p.end('');
  await until(() => p.lines.length === 2);
  assert.equal(procs[1].lines.length, 0);
  p.say('kept'); p.end('kept'); await b.done;
  assert.equal(b.out, 'kept');
  await until(() => !procs[1].alive);
  assert.equal(living().length, 1);
});

test('a spare gets every block whole: nothing points back to a line it never read', async () => {
  const p = await fresh();
  const long = 'B'.repeat(600);
  const text = (q) => [long, 'x', q, 'r', 's'].join('\n\n');
  await cutOff(p, text('one'));
  const b = line(text('two'));
  await until(() => procs[1].lines.length);
  assert.equal(procs[1].lines[0], text('two'));
  procs[1].end('ok'); await b.done;
});

test('one spare at a time: a line cut off on the spare starts no second one', async () => {
  const p = await fresh();
  await cutOff(p);
  const b = line('second line');
  await until(() => procs[1].lines.length);
  procs[1].say('half '); await until(() => b.out);
  b.ac.abort(); await b.done;
  assert.equal(procs.length, 2);
  assert.equal(readyFor(MODEL, CALLER), null, 'the third line goes the usual way');
  procs[1].end(''); await until(() => !procs[1].alive);
  assert.equal(procs.length, 2);
});

test('two lines at once: the spare takes one, the other fails before its first word', async () => {
  const p = await fresh({ SPARE_WAIT_MS: 150 });
  await cutOff(p);
  const b = line('b'), c = line('c');
  await wait(60);
  procs[1].say('only one'); procs[1].end('');
  await Promise.all([b.done, c.done]);
  assert.deepEqual([b.out, c.out].sort(), ['', 'only one']);
  assert.equal((b.err || c.err).beforeFirst, true);
  assert.equal(p.lines.length, 1);
  assert.equal(procs[1].lines.length, 1);
});

test('a spare that does not warm: the usual way, with nothing sent', async () => {
  const p = await fresh({ SPARE_WAIT_MS: 150 });
  warmMs = 'die';
  await cutOff(p);
  const b = line('second line'); await b.done;
  assert.equal(b.err.beforeFirst, true); assert.equal(b.out, '');
  assert.equal(procs[1].lines.length, 0);
  assert.equal(readyFor(MODEL, CALLER), null);
});

test('a spare too slow to warm: the wait is bounded', async () => {
  const p = await fresh({ SPARE_WAIT_MS: 120 });
  warmMs = null;
  await cutOff(p);
  const t = Date.now(); const b = line('second line'); await b.done;
  assert.equal(b.err.beforeFirst, true);
  assert.ok(Date.now() - t < 400);
});

test('cut off again while waiting for the spare: nothing is sent to any program', async () => {
  const p = await fresh();
  warmMs = 300;
  await cutOff(p);
  const b = line('second line'); await wait(20); b.ac.abort(); await b.done;
  await wait(350);
  assert.ok(b.err); assert.equal(procs[1].lines.length, 0); assert.equal(p.lines.length, 1);
});

test('an answer that does not end in time: the spare becomes the kept program', async () => {
  const p = await fresh({ DRAIN_MS: 120 });
  await cutOff(p);
  await until(() => !p.alive);
  await until(() => kept.get(MODEL)?.proc === procs[1]);
  assert.equal(spare.size, 0); assert.equal(procs.length, 2);
  const b = line('second line');
  await until(() => procs[1].lines.length); procs[1].end('ok'); await b.done;
  assert.ok(procs[1].alive, 'it stays, as the kept program');
});

test('the same while the spare is answering: its line is not touched, and it stays', async () => {
  const p = await fresh({ DRAIN_MS: 150 });
  await cutOff(p);
  const b = line('second line');
  await until(() => procs[1].lines.length);
  procs[1].say('a ');
  await until(() => !p.alive); await wait(20);
  procs[1].say('b'); procs[1].end('');
  await b.done;
  assert.equal(b.out, 'a b'); assert.ok(procs[1].alive); assert.equal(kept.get(MODEL).proc, procs[1]);
});

test('after MAX_TURNS lines the spare is the fresh program: no third one', async () => {
  const p = await fresh({ MAX_TURNS: 1 });
  await cutOff(p);
  keep();
  await until(() => kept.get(MODEL)?.proc === procs[1]);
  assert.equal(procs.length, 2); assert.equal(spare.size, 0);
  p.end(''); await until(() => !p.alive);
  assert.equal(living().length, 1);
});

test('turning it off closes the spare too; a spare is started with no window', async () => {
  const p = await fresh();
  await cutOff(p);
  assert.equal(living().length, 2);
  assert.ok(spawnOpts.every((o) => o.windowsHide === true));
  setKeepReady(false);
  assert.equal(living().length, 0);
  assert.equal(readyFor(MODEL, CALLER), null);
  setKeepReady(true); forTests.stopAll();
  await wait(1100); // its own keep() comes a second later
});

test('a side job that is cut off warms no spare', async () => {
  const p = await fresh();
  const a = line('plan', readyFor(MODEL, 'router-talk-sheet-plan'));
  await until(() => p.lines.length); a.ac.abort(); await a.done;
  assert.equal(procs.length, 1);
  p.end('');
});

test('who may wait for a spare, and whose fresh answer is spoken as written', async () => {
  assert.equal(waitsForSpare('router-smart-more'), true);
  assert.equal(waitsForSpare('router-person'), false, 'never another person');
  assert.equal(waitsForSpare('router-talk-sheet-plan'), false);
  assert.equal(waitsForSpare('router-photo'), false);
  assert.equal(waitsForSpare('project-notes'), false);
  assert.equal(streamsFresh(MODEL, 'router-smart-more'), true);
  assert.equal(streamsFresh(MODEL, 'router-person'), false);
  assert.equal(streamsFresh('anthropic:claude-haiku-5-5', 'router'), false, 'only the pick');
  assert.equal(streamsFresh('openrouter:x', 'router'), false);
  const p = await fresh();
  assert.equal(readyFor(MODEL, 'router-person'), null, 'the kept program neither');
  await cutOff(p);
  await until(() => spare.get(MODEL)?.usable());
  assert.equal(readyFor(MODEL, 'router-person'), null);
  assert.equal(readyFor(MODEL, 'router-photo'), null);
});

test("the plan's limit (status 429): no new program until LIMIT_MS has passed (Dec 12)", async () => {
  Object.assign(READY, saved, { LIMIT_MS: 300 }); procs = []; spawnOpts = []; warmMs = 'limit';
  keep();
  await until(() => procs.length === 1 && !procs[0].alive);
  assert.equal(procs.length, 1);
  keep(); keep();
  await wait(30);
  assert.equal(procs.length, 1, 'not started again while the plan is out');
  assert.equal(readyFor(MODEL, CALLER), null, 'the line goes its usual other way');
  await wait(320);
  warmMs = 20;
  keep();
  await until(() => keptFree(MODEL));
  assert.equal(procs.length, 2, 'tried again after LIMIT_MS');
  Object.assign(READY, saved);
});

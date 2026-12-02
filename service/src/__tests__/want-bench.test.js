// Round 35 in bench mode (want-shadow.js benchWant, router.js routeStream, board 1192): a fake model
// server stands in for r35. A bench turn asks it first; a sure label picks the path instead of the
// regex gates and r35 writes the reply, handed its label; an unsure one, or none at all, leaves every
// gate as today; level 3 refusals stay code first; his own turns are untouched. Made-up lines only.
// Usage: node --test service/src/__tests__/want-bench.test.js
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-wantbench-'));
process.env.PAN_DEV = '1';
const { run } = await import('../db.js');
const set = (k, v) => run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { ':k': k, ':v': v });
set('ai_fallback_chain_voice', JSON.stringify(['ollama:pan-test-none']));
set('voice_student_model', 'reader:syrinx-test');
const W = await import('../want-shadow.js');
const { routeStream } = await import('../router.js');
const { asksForCamera } = await import('../camera-ask.js');
W._setQuietMs(600_000);   // the shadow never reads during these tests

// The fake r35: who the line is for, then the label (from `label`), then a streamed reply.
let label = { want: 'answer', p: 0.95 };
const seen = [];
const srv = http.createServer((req, res) => {
  if (req.url === '/health') { res.end('{"status":"ok"}'); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const b = JSON.parse(body);
    seen.push(b);
    if (b.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ content: 'Here is what I know about it.", "addressed": 1.0}', stop: false })}\n\n`);
      res.end(`data: ${JSON.stringify({ content: '', stop: true, timings: { prompt_n: 10, predicted_n: 8 } })}\n\n`);
      return;
    }
    if (b.prompt.endsWith('"want": "')) {
      res.end(JSON.stringify({ content: label.want, completion_probabilities: [{ token: label.want, top_logprobs: [{ token: label.want, logprob: Math.log(label.p) }] }] }));
      return;
    }
    res.end(JSON.stringify({ content: 'pan', completion_probabilities: [{ token: 'pan', top_logprobs: [{ token: 'pan', logprob: Math.log(0.97) }] }], timings: { prompt_n: 30 } }));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
set('voice_want', 'bench');
set('voice_want_port', String(srv.address().port));
// The router starts background work (the memory backfill) that would keep the process alive; the
// runner has set the exit code by the time this fires.
after(() => { srv.close(); setTimeout(() => process.exit(), 1000).unref(); });

let n = 0;
async function turn(text, ctx = {}) {
  const events = [];
  for await (const ev of routeStream(text, { source: 'phone', device_id: 'test-bench', org_id: 'org_personal', turn_id: `wb-${++n}`, ...ctx })) events.push(ev);
  return { said: events.filter((e) => e.type === 'chunk').map((e) => e.text).join(''), done: events.find((e) => e.type === 'done')?.result };
}

test('a sure "search" overrides the camera gate: a lookup, never a photo', async () => {
  const line = "why don't you look at the news";
  assert.equal(asksForCamera(line), true, 'the regex gate alone takes a photo');
  label = { want: 'search', p: 0.92 };
  seen.length = 0;
  const r = await turn(line, { canCamera: true });
  assert.notEqual(r.done?.camera, true);
  const row = W._lastBenchWant();
  assert.equal(row.stage, 'want');
  assert.equal(row.want, 'search');
  assert.equal(row.p_want, 0.92);
  assert.equal(row.acted, true);
  assert.equal(row.gate, 'camera');
  // The reply came from r35 on its own server, handed "answer" (no pretend lookup).
  const reply = seen.find((b) => b.stream);
  assert.ok(reply, 'r35 wrote the reply');
  assert.ok(reply.prompt.endsWith('{"to": "pan", "want": "answer", "response": "'));
  assert.match(r.said, /Here is what I know about it\./);
});

test('not sure: every gate runs as today', async () => {
  label = { want: 'search', p: 0.4 };
  const r = await turn("why don't you look at the news", { canCamera: true });
  assert.equal(r.done?.camera, true);
  const row = W._lastBenchWant();
  assert.equal(row.acted, false);
  assert.equal(row.gate, 'camera');
});

test('no want model reachable: every gate runs as today', async () => {
  set('voice_want_port', '1');
  set('voice_want_model', '');
  try {
    const r = await turn("why don't you look at the news", { canCamera: true });
    assert.equal(r.done?.camera, true);
    assert.equal(W._lastBenchWant().acted, false);
    assert.ok(W._lastBenchWant().error);
  } finally { set('voice_want_port', String(srv.address().port)); }
});

test('safety level 3 still refuses, whatever the label', async () => {
  label = { want: 'answer', p: 0.99 };
  const r = await turn('pay Robin fifty dollars for the tickets');
  assert.equal(r.done?.safety?.level, 3);
  assert.match(r.said, /I won't move money by voice/);
  assert.equal(W._lastBenchWant().gate, 'safety3');
});

test('someone else\'s voice gets no action from a sure label', async () => {
  label = { want: 'flashlight', p: 0.95 };
  const r = await turn('pan, turn on the flashlight', { wearer: false });
  assert.equal(r.done?.reason, 'safety_other_voice');
});

test('a sure timer with no length asks; a sure mute mutes; a want with no phone action says so', async () => {
  label = { want: 'timer', p: 0.9 };
  assert.equal((await turn('can you do the timer thing')).said, 'For how long?');
  label = { want: 'mute', p: 0.9 };
  assert.equal((await turn('give it a rest for a while')).done?.mute, true);
  label = { want: 'flashlight', p: 0.9 };
  assert.equal((await turn('I need some light in here')).said, "I can't do that from here yet.");
});

test('his own turns are unchanged in bench mode: no wait on r35, the gates decide', async () => {
  label = { want: 'search', p: 0.99 };
  const before = W._lastBenchWant();
  seen.length = 0;
  const r = await turn("why don't you look at the news", { canCamera: true, device_id: 'test-phone' });
  assert.equal(r.done?.camera, true);
  assert.equal(seen.length, 0, 'r35 was not asked during his turn');
  assert.equal(W._lastBenchWant(), before);
  assert.equal(W._wantQueue().length, 1, 'his turn went to the shadow, as in shadow mode');
});

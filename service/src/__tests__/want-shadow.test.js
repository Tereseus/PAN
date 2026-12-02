// Round 35 in shadow (want-shadow.js, board 1192): a fake model server stands in for r35. Checks the
// label reading, that a turn waits for quiet, that a new turn stops a read in flight and the turn is
// read again, and that bench turns and voice_want off are left alone. Made-up lines only.
// Usage: node --test service/src/__tests__/want-shadow.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-want-'));
process.env.PAN_DEV = '1';
const { run } = await import('../db.js');
const W = await import('../want-shadow.js');

const set = (k, v) => run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { ':k': k, ':v': v });

test('labels and odds', () => {
  assert.equal(W.labelOf('timer'), 'timer');
  assert.equal(W.labelOf(' open_app"'), 'open_app');
  assert.equal(W.labelOf('weather'), 'other:weather');
  assert.equal(W.labelOf(''), 'empty');
  assert.equal(W.firstTokenOdds({ completion_probabilities: [{ token: 'tim', top_logprobs: [{ token: 'tim', logprob: Math.log(0.9) }] }] }), 0.9);
  assert.equal(W.firstTokenOdds({}), null);
});

test('off, bench turns and no prompt are not queued', () => {
  set('voice_want', 'off');
  assert.equal(W.shadowWant({ turn: 't0', device: 'phone-a', prompt: 'x', text: 'x' }), false);
  set('voice_want', 'shadow');
  assert.equal(W.shadowWant({ turn: 't0', device: 'phone-bench', prompt: 'x', text: 'x' }), false);
  assert.equal(W.shadowWant({ turn: 't0', device: 'phone-a', prompt: '', text: 'x' }), false);
});

test('waits for quiet, stops for a new turn, then reads the turn again', async () => {
  let calls = 0, slow = true;
  const srv = http.createServer((req, res) => {
    if (req.url === '/health') { res.end('{"status":"ok"}'); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls++;
      const b = JSON.parse(body);
      const want = b.prompt.endsWith('"want": "');
      const answer = want
        ? { content: 'timer', completion_probabilities: [{ token: 'timer', top_logprobs: [{ token: 'timer', logprob: Math.log(0.8) }] }] }
        : { content: 'pan', completion_probabilities: [{ token: 'pan', top_logprobs: [{ token: 'pan', logprob: Math.log(0.95) }, { token: 'room', logprob: Math.log(0.05) }] }], timings: { prompt_n: 40 } };
      const send = () => { if (!res.writableEnded) res.end(JSON.stringify(answer)); };
      if (slow && !want) setTimeout(send, 600); else send();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  set('voice_want', 'shadow');
  set('voice_want_port', String(srv.address().port));
  W._setQuietMs(200);
  const t1 = W.wantTurnStarted();
  assert.equal(W.shadowWant({ turn: 'turn-1', device: 'phone-a', prompt: 'Mic heard: "ten minutes for the pasta please"', text: 'ten minutes' }), true);
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(calls, 0, 'never while the reply is still being made (car drive Dec 2)');
  W.wantTurnEnded(t1);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(calls, 0, 'not before he has gone quiet');
  await new Promise((r) => setTimeout(r, 1300));   // the slow read is in flight now
  assert.equal(calls, 1);
  const t2 = W.wantTurnStarted();                   // he talks again: the read stops
  assert.equal(W._wantQueue().length, 1, 'still queued');
  slow = false;
  W.wantTurnEnded(t2);
  await new Promise((r) => setTimeout(r, 1500));
  const row = W._lastShadow();
  assert.ok(row, 'read again after the next quiet spell');
  assert.equal(row.turn, 'turn-1');
  assert.equal(row.to, 'pan');
  assert.equal(row.p_pan, 0.95);
  assert.equal(row.want, 'timer');
  assert.equal(row.p_want, 0.8);
  assert.equal(row.live_path, 'reply');
  assert.equal(W._wantQueue().length, 0);
  srv.close();
});

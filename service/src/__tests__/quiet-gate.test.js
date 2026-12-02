// Stay quiet on noise, echo and not sure replies (quiet-gate.js, board 1154). Every line is made up.
// Usage: node service/src/__tests__/quiet-gate.test.js
import assert from 'assert/strict';
import { quietGate, quietReason, noiseLine, echoLine, callsPan } from '../quiet-gate.js';

const ans = (response, extra = {}) => ({ intent: 'query', response, ...extra });

// The pieces
assert.equal(noiseLine('uh huh'), true);
assert.equal(noiseLine('yeah okay so'), true);
assert.equal(noiseLine('what is the capital of Peru'), false);
assert.equal(echoLine('the bakery opens at seven', 'User: when\nPAN: The bakery opens at seven tomorrow.'), true);
assert.equal(echoLine('can we get bread there', 'PAN: The bakery opens at seven tomorrow.'), false);
assert.equal(callsPan('Pan, what time is it'), true);
assert.equal(callsPan('what time is it, pan?'), true);
assert.equal(callsPan('Pan is slow today'), false);
assert.equal(callsPan('Jupiter, what time is it', 'Jupiter'), true);

// The rule
const room = { text: 'mm right', history: '' };
assert.equal(quietReason(room, ans('Right, sounds good.'), 0.4), 'noise');
assert.equal(quietReason(room, ans('Right, sounds good.'), 0.97), null, 'sure it is for PAN');
assert.equal(quietReason(room, ans('Right, sounds good.'), undefined), null, 'no odds: no noise rule');
assert.equal(quietReason({ text: 'Pan, okay' }, ans('Okay.'), 0.1), null, 'named');
assert.equal(quietReason({ text: 'okay', addressedNow: true }, ans('Okay.'), 0.1), null, 'the assistant button');
assert.equal(quietReason({ text: 'yes', history: 'PAN: Want the long version?' }, ans('Here it is.'), 0.5), null, 'his answer to its question');
assert.equal(quietReason({ text: 'and Saturday?', his: true, sincePanMs: 4000 }, ans('Saturday it opens at ten.'), 0.3), null, 'his short follow up moments after PAN spoke');
assert.equal(quietReason({ text: 'and Saturday?', his: true, sincePanMs: 60000 }, ans('Saturday it opens at ten.'), 0.3), 'noise', 'a minute later it is not a follow up');
assert.equal(quietReason({ text: 'the bakery opens at seven', his: true, sincePanMs: 1200, history: 'PAN: The bakery opens at seven tomorrow.' }, ans('Great.'), 0.4), 'noise', 'an echo heard as his voice is still caught');
assert.equal(quietReason({ text: 'and then the blue one goes on top of the shelf' }, ans("I'm not sure."), 0.6), 'not_sure');
assert.equal(quietReason({ text: 'and then the blue one goes on top of the shelf' }, ans("What do you mean by the blue one?"), 0.6), 'not_sure');
// Board 1154 (Dec 2): a real question with fair odds gets its "not sure" answer spoken.
assert.equal(quietReason({ text: 'are you sure the brackets will fit' }, ans("I'm not sure."), 0.825), null);
assert.equal(quietReason({ text: 'are you sure the brackets will fit' }, ans("I'm not sure."), 0.79), 'not_sure');
assert.equal(quietReason({ text: 'and then the blue one goes on top of the shelf' }, ans('The blue one is heavier.'), 0.6), null);
assert.equal(quietReason({ text: 'and then the blue one goes on top of the shelf' }, ans('Sorry, I ran into a problem thinking that through. Try again.'), undefined), 'fault_unclear', 'fault line: odds unknown');
assert.equal(quietReason({ text: 'what is the tallest tree in the world' }, ans('Sorry, I ran into a problem thinking that through. Try again.'), 0.99), null, 'fault line on a line clearly for PAN');
assert.equal(quietReason({ text: 'skip it' }, { intent: 'music', response: 'Skipping.', route: 'music' }, 0.3), null, 'an action is never dropped');
assert.equal(quietReason(room, { intent: 'ambient', response: '' }, 0.1), null);

// The gate over a stream
async function* stream(chunks, result, probe, pAt = 0) {
  for (let i = 0; i < chunks.length; i++) { if (i === pAt && probe) probe.pPan = result.p_pan; yield { type: 'chunk', text: chunks[i] }; }
  yield { type: 'done', result };
}
async function collect(gen) { const out = []; for await (const e of gen) out.push(e); return out; }
const said = (evs) => evs.filter((e) => e.type === 'chunk').map((e) => e.text).join('');
const logs = [];
const log = (l) => logs.push(l);

{ // noise with low odds: nothing spoken, the done is quiet with a reason
  const probe = {};
  const evs = await collect(quietGate(stream(['Right, ', 'sounds good.'], ans('Right, sounds good.', { p_pan: 0.3 }), probe), room, probe, log));
  assert.equal(said(evs), '');
  const done = evs.at(-1);
  assert.equal(done.result.intent, 'ambient');
  assert.equal(done.result.reason, 'noise');
  assert.equal(done.result.response, '');
}
{ // a real answer to a long line streams as soon as its first sentence is out
  const probe = {};
  const src = stream(['The blue one ', 'is heavier. ', 'Put it at the bottom.'], ans('The blue one is heavier. Put it at the bottom.', { p_pan: 0.7 }), probe);
  const evs = await collect(quietGate(src, { text: 'and then the blue one goes on top of the shelf' }, probe, log));
  assert.equal(said(evs), 'The blue one is heavier. Put it at the bottom.');
  assert.equal(evs.at(-1).result.intent, 'query');
}
{ // a not sure reply to a long line, odds under the bar: quiet
  const probe = {};
  const evs = await collect(quietGate(stream(["I'm not sure", '.'], ans("I'm not sure.", { p_pan: 0.6 }), probe), { text: 'and then the blue one goes on top of the shelf' }, probe, log));
  assert.equal(said(evs), '');
  assert.equal(evs.at(-1).result.reason, 'not_sure');
}
{ // "I'm not sure. It depends on ..." has content after it: spoken
  const probe = {};
  const r = "I'm not sure. It depends on how long the paint has dried.";
  const evs = await collect(quietGate(stream(["I'm not sure. ", 'It depends on how long the paint has dried.'], ans(r, { p_pan: 0.6 }), probe), { text: 'can we put the shelf up tonight or not' }, probe, log));
  assert.equal(said(evs), r);
}
{ // named: untouched, not even held
  const probe = {};
  const evs = await collect(quietGate(stream(['Okay.'], ans('Okay.', { p_pan: 0.1 }), probe), { text: 'Pan okay' }, probe, log));
  assert.equal(said(evs), 'Okay.');
}
{ // the fault line with no odds at all (the model failed before the reader): quiet
  const probe = {};
  const fault = 'Sorry, I ran into a problem thinking that through. Try again.';
  const evs = await collect(quietGate(stream([fault], ans(fault)), { text: 'we could go by the river path later' }, probe, log));
  assert.equal(said(evs), '');
  assert.equal(evs.at(-1).result.reason, 'fault_unclear');
}
{ // other events held with a quiet reply still go out, in order
  const probe = {};
  async function* s() { probe.pPan = 0.2; yield { type: 'chunk', text: 'Mm.' }; yield { type: 'listen_mode', mode: 'normal' }; yield { type: 'done', result: ans('Mm.', { p_pan: 0.2 }) }; }
  const evs = await collect(quietGate(s(), { text: 'mm' }, probe, log));
  assert.deepEqual(evs.map((e) => e.type), ['listen_mode', 'chunk', 'done']);
  assert.equal(said(evs), '');
}
assert.ok(logs.every((l) => l.startsWith('[quiet-gate] quiet')));
console.log('quiet-gate: all passed');

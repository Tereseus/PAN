// ΠAN only says done when the turn carries the action (action-receipt.js, board 1148). Made-up lines.
// Usage: node service/src/__tests__/action-receipt.test.js
import assert from 'assert/strict';
import { asksForDeed, claimsDeed, checkReceipt, receiptGate } from '../action-receipt.js';

assert.equal(asksForDeed('Set a timer for ten minutes.'), true);
assert.equal(asksForDeed('Can you play some quiet piano music'), true);
assert.equal(asksForDeed('Pan, turn on the porch light'), true);
assert.equal(asksForDeed('What is the tallest mountain in Chile?'), false);
assert.equal(asksForDeed('I set the table already'), false);

assert.equal(claimsDeed('Ten minutes it is.'), true);
assert.equal(claimsDeed('Playing some piano now.'), true);
assert.equal(claimsDeed('Should I set it for ten minutes?'), false, 'a question');
assert.equal(claimsDeed("I can't set timers from here."), false, 'a no');
assert.equal(claimsDeed('Ten minutes is a good length for tea.'), false);
assert.equal(claimsDeed('Got it. I will keep things low.'), true);
assert.equal(claimsDeed('On.'), true);
assert.equal(claimsDeed("Got it, but I can't change the volume from here."), false);
assert.equal(checkReceipt('Turn on the flashlight', { intent: 'query', response: 'On.' }).response, "I didn't change that setting. Ask me again.");

// No action behind the claim: replaced
const fixed = checkReceipt('Set a timer for ten minutes.', { intent: 'query', response: 'Ten minutes it is.' });
assert.equal(fixed.response, "I didn't set that, so nothing is running. Ask me again.");
assert.equal(fixed.reason, 'no_receipt');
// The action is there: kept
assert.equal(checkReceipt('Set a timer for ten minutes.', { intent: 'device', response: 'Timer set for ten minutes.', actions: [{ type: 'timer' }] }), null);
assert.equal(checkReceipt('Play some jazz', { intent: 'music', route: 'music', response: 'Playing jazz.' }), null);
// Not an action line: never touched
assert.equal(checkReceipt('how long do eggs take', { intent: 'query', response: 'Done in about nine minutes.' }), null);

async function* s(result, chunks) { for (const c of chunks) yield { type: 'chunk', text: c }; yield { type: 'done', result }; }
async function collect(g) { const out = []; for await (const e of g) out.push(e); return out; }
const said = (evs) => evs.filter((e) => e.type === 'chunk').map((e) => e.text).join('');
const quiet = () => {};
{
  const evs = await collect(receiptGate(s({ intent: 'query', response: 'Calling Robin now.' }, ['Calling ', 'Robin now.']), 'Call Robin', quiet));
  assert.equal(said(evs), "I didn't place that call. Ask me again.");
  assert.equal(evs.at(-1).result.claimed, 'Calling Robin now.');
}
{
  const evs = await collect(receiptGate(s({ intent: 'device', response: 'Calling Robin.', actions: [{ type: 'call' }] }, ['Calling Robin.']), 'Call Robin', quiet));
  assert.equal(said(evs), 'Calling Robin.');
}
{
  const evs = await collect(receiptGate(s({ intent: 'query', response: 'About nine minutes.' }, ['About nine minutes.']), 'how long do eggs boil', quiet));
  assert.equal(said(evs), 'About nine minutes.');
}
console.log('action-receipt: all passed');

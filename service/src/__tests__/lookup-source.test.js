import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteLookup, lookupAnswer, asksAboutLookup, _reset } from '../lookup-source.js';

test('which lines ask whether PAN looked something up', () => {
  for (const s of ['Did you look it up?', 'why did you look that one up and not the other', "Why didn't you look up the first one?", 'did you search for that', 'Did you google it?', 'how come you looked it up', 'did you check online'])
    assert.ok(asksAboutLookup(s), s);
  for (const s of ['can you look it up', "why don't you look it up", 'please search for it', 'look it up', 'what did you see', 'did you hear that', 'I looked it up yesterday'])
    assert.ok(!asksAboutLookup(s), s);
});

test('the real Nov 30 talk: one answered from memory, one looked up with only page titles', () => {
  _reset();
  noteLookup('pixel', 'What about why do we yawn?', { engine: 'duckduckgo', notes: ['7 things you should know about yawning - Health News', '5 Things Your Yawns Can Tell You About Your Health', 'Why Do We Yawn & Is It Normal? - Health Clinic', 'Why Do We Yawn?'] });
  const history = 'User: Why do we sneeze?\nPAN: To clear dust out of your nose.\nUser: what about why do we yawn\nPAN: It may cool the brain.';
  const a = lookupAnswer('Why did you look up one and not the other?', { device: 'pixel', history });
  assert.match(a, /^"Why do we sneeze": I didn't look that up\. I answered from what I know\./);
  assert.match(a, /"why do we yawn": I looked it up on DuckDuckGo and got 4 lines, but only page titles and blurbs/);
});

test('a lookup with real lines, an empty one, and another device', () => {
  _reset();
  noteLookup('pixel', 'who won the world cup in 2022', { engine: 'duckduckgo', notes: ['Argentina won the 2022 World Cup, beating France on penalties in the final.', 'Lionel Messi was named the best player.'] });
  noteLookup('pixel', 'what is the price of gold today', null);
  const h = 'User: who won the world cup in 2022\nPAN: Argentina.\nUser: what is the price of gold today\nPAN: I am not sure.';
  const a = lookupAnswer('did you look those up', { device: 'pixel', history: h });
  assert.match(a, /"who won the world cup in 2022": I looked it up on DuckDuckGo and answered from the 2 lines I got\./);
  assert.match(a, /"what is the price of gold today": I tried to look it up, but nothing came back/);
  assert.equal(lookupAnswer('did you look those up', { device: 'car', history: '' }), "I haven't looked anything up in this talk.");
  assert.equal(lookupAnswer('what time is it', { device: 'pixel', history: h }), '');
});

test('the phone and the hub heard one word differently', () => {
  _reset();
  noteLookup('pixel', 'Why is the sea salty?', { engine: 'bing', notes: ['Rain washes minerals from rocks into rivers, which carry them to the sea.'] });
  const a = lookupAnswer('did you look that up', { device: 'pixel', history: 'User: why is the see salty' });
  assert.match(a, /I looked it up on Bing/);
});

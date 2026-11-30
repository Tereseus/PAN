// Serious and emotional lines go to the smart model (stakes.js, board 1152). Made-up lines.
// Usage: node service/src/__tests__/stakes.test.js
import assert from 'assert/strict';
import { stakesOf, stakesPrompt } from '../stakes.js';

const eq = (t, k) => assert.equal(stakesOf(t), k, t);
eq('my dad died this morning', 'grief');
eq('Pan, my dog passed away', 'grief');
eq("I'm so scared", 'distress');
eq("I can't cope anymore", 'distress');
eq('I want to die', 'crisis');
eq('my chest hurts and I feel dizzy', 'emergency');
eq('should I quit my job', 'decision');
eq('I got laid off today', 'decision');
// Ordinary lines keep their road
eq('what time is it', null);
eq('the battery died again', null);
eq('my character died in the game', null);
eq('in the film his dad died', null);
eq("I'm so tired", null);
eq('should I bring a jacket', null);
eq('that joke killed me', null);
const p = stakesPrompt('grief', 'my dad died this morning', 'User: hi\nPAN: Hi.\nUser: rough day');
assert.ok(/rough day/.test(p) && /close friend/.test(p) && /no dashes/.test(p));
console.log('stakes: all passed');

// Told rules (told-rules.js, board 1137). Made-up lines only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleFrom, ruleFor, contentWords } from '../told-rules.js';

test('a rule with the trigger in it', () => {
  const r = ruleFrom('Whenever someone asks how old the cat is, you have to say she is three hundred years old.');
  assert.ok(r);
  assert.deepEqual(contentWords(r.trigger).sort(), ['cat', 'old']);
});

test('"if I say that" means his line before', () => {
  const history = 'User: How tall is my brother?\nPAN: I have no idea.';
  const r = ruleFrom('Okay, if I ever say that in front of my friends, you gotta say he is nine feet tall, with a scientific explanation.', history);
  assert.ok(r);
  assert.equal(r.trigger, 'How tall is my brother?');
});

test('a later line that asks the same thing finds the rule', () => {
  const rules = [{ trigger: 'How tall is my brother?', text: 'say nine feet' }];
  assert.ok(ruleFor('Alright, so how tall is my brother?', rules));
  assert.equal(ruleFor('How tall is the Eiffel Tower?', rules), null);
});

test('not a rule: a condition with no instruction, or an instruction with no condition', () => {
  assert.equal(ruleFrom('If I say something dumb, that is on me.'), null);
  assert.equal(ruleFrom('You have to say it louder.'), null);
  assert.equal(ruleFrom('When I said that I meant the other one.'), null);
});

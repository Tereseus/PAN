// Being taught goes to the bigger model's TEACH rule, the ask and the lesson's short lines (board 1124).
// The lines are the teaching bench's own (made up, evals/teaching/cases.json).
// Usage: node service/src/__tests__/teaching.test.js
const assert = (await import('node:assert/strict')).default;
const { asksToBeTaught, lessonGoesOn } = await import('../intuition/reader.js');

let failed = 0;
function test(name, fn) { try { fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

test('teach asks', () => {
  for (const l of ['Pan, can you teach me to tie a bowline knot, step by step?', 'Pan, walk me through fixing a flat bike tire.',
    'Pan, coach me through a proper plank.', 'Pan, how do I paint a wall? One step at a time please.', 'Pan, talk me through tying a tie.',
    'Pan, explain how to add one third and one quarter, step by step.', 'Pan, guide me through box breathing.', 'How do I tie a reef knot?'])
    assert.equal(asksToBeTaught(l), true, l);
});

test('not teach asks', () => {
  for (const l of ['What time is it in Tokyo?', 'Teach them a lesson, that guy.', 'I walked through the park today.', 'How do I look?', 'Play some music.'])
    assert.equal(asksToBeTaught(l), false, l);
});

const lesson = 'You: Pan, teach me to make an omelette, one step at a time.\nPAN: Crack two eggs into a bowl and whisk them. Tell me when that is done.';
test('a lesson goes on', () => {
  for (const l of ['Eggs are whisked.', 'What does fold mean here?', "Done, it's folded.", 'Okay, I made the loop. What now?'])
    assert.equal(lessonGoesOn(l, lesson), true, l);
});

test('no lesson, or a long new line', () => {
  assert.equal(lessonGoesOn('Eggs are whisked.', 'You: what time is it\nPAN: Ten past three.'), false);
  assert.equal(lessonGoesOn('By the way I was thinking about the trip next week and whether we should take the car or the train to the coast', lesson), false);
  const old = lesson + '\nYou: a\nPAN: b\nYou: c\nPAN: d\nYou: e\nPAN: f\nYou: g\nPAN: h';
  assert.equal(lessonGoesOn('Next?', old), false);
});

test('a teach ask that went nowhere is no lesson (Dec 1)', () => {
  const nowhere = "You: show me how to fix this lamp\nPAN: I can't tell from here.\nYou: will it rain on Friday\nPAN: No, dry all day.";
  assert.equal(lessonGoesOn('How soon before it is ready?', nowhere), false);
  const finished = lesson + "\nYou: Done.\nPAN: Fold it over and slide it onto a plate. You're done, enjoy it.";
  assert.equal(lessonGoesOn('Thanks, what time is it?', finished), false);
  assert.equal(lessonGoesOn('What does fold mean?', lesson + "\nYou: Done.\nPAN: Pour the eggs into the hot pan. Got it?"), true);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

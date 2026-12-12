// Board 1251: the idea catcher's pure parts. node service/src/__tests__/ideas.test.js
import assert from 'node:assert/strict';
import { ideasFrom, ideaPrompt } from '../ideas.js';
assert.deepEqual(ideasFrom('[{"idea":"Pay people for ideas through the dividend","said":"give them money"}]'), [{ idea: 'Pay people for ideas through the dividend', said: 'give them money' }]);
assert.deepEqual(ideasFrom('Sure: [] nothing'), []);
assert.deepEqual(ideasFrom('no json here'), []);
assert.deepEqual(ideasFrom('[{"idea":"short"}]'), [], 'too short to be an idea');
assert.match(ideaPrompt(['make the car hold shorter']), /- make the car hold shorter/);
console.log('ideas ok');

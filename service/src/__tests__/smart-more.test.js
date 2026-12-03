// smart-more.js pure parts: private unless the world clearly wins, and the prompt holds only the
// date, the last lines of the talk, his line and the rule.
import assert from 'node:assert/strict';
import { privateFromScores, kindFromScores, smartMorePrompt, PRIVATE_BAR } from '../smart-more.js';
import { wordCount } from '../reader-alone.js';

assert.equal(privateFromScores([]), true, 'nothing read: stays home');
assert.equal(privateFromScores(null), true);
assert.equal(privateFromScores([{ cls: 'his', s: 0.7 }, { cls: 'world', s: 0.6 }]), true);
assert.equal(privateFromScores([{ cls: 'world', s: 0.7 }, { cls: 'his', s: 0.6 }]), false);
assert.equal(privateFromScores([{ cls: 'world', s: 0.61 }, { cls: 'his', s: 0.6 }], { over: 0.02 }), true, 'a close call stays home');
assert.ok(PRIVATE_BAR.over >= 0);
assert.equal(kindFromScores([{ cls: 'talk', s: 0.7 }, { cls: 'world', s: 0.5 }, { cls: 'his', s: 0.4 }]), 'talk');
assert.equal(kindFromScores([{ cls: 'talk', s: 0.7 }, { cls: 'his', s: 0.69 }]), 'his', 'close to private: stays home');
assert.equal(kindFromScores([{ cls: 'world', s: 0.7 }, { cls: 'talk', s: 0.6 }, { cls: 'his', s: 0.5 }]), 'world');
assert.equal(kindFromScores([{ cls: 'his', s: 0.7 }, { cls: 'world', s: 0.5 }]), 'his');
// Words in any script: a Japanese question is not one word.
assert.equal(wordCount('hey how is it going'), 5);
assert.ok(wordCount('電気自動車って本当に環境にいいと思う？') > 6);
assert.equal(wordCount('πώς δουλεύει ο πληθωρισμός'), 4);

const hist = '\nRecent conversation:\n' + Array.from({ length: 10 }, (_, i) => `${i % 2 ? 'PAN' : 'User'}: line ${i}`).join('\n') + '\n';
const p = smartMorePrompt('THINK', 'is "it" worth it', hist, 'Wed Dec 02 2026');
assert.ok(p.startsWith('Today is Wed Dec 02 2026.'));
assert.ok(p.includes('line 9') && p.includes('line 4') && !p.includes('line 3'), 'only the last six lines of the talk');
assert.ok(!p.includes('Recent conversation:'));
assert.ok(p.includes(`He just said: "is 'it' worth it"`));
assert.ok(p.includes('real thought'));
assert.ok(p.includes('in the language of his line'));
assert.ok(smartMorePrompt('WORLD', 'x').includes('real knowledge'));
assert.ok(!smartMorePrompt('ASKED', 'x', '').includes('The last lines'), 'no talk, no talk block');
console.log('smart-more ok');
process.exit(0);

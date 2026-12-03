// talk-sheet pure parts (board 1206): fact versions, stale drafts, topics on the stack, the move
// from scores, the command line, the brief in a fixed order, the check's answer.
import assert from 'node:assert/strict';
import { newSheet, addFact, addCorrection, staleDraft, shiftTopic, resumeTopic, setTopic, setQuestion, noteSaid, render, LIMITS } from '../talk-sheet/sheet.js';
import { moveFromScores, parseCommand, commandPrompt, MOVES, pairText, readerFeatures, readerScores } from '../talk-sheet/moves.js';
import { buildBrief, RULES } from '../talk-sheet/brief.js';
import { parseCheck, checkPrompt, contradicts } from '../talk-sheet/check.js';
import { lastPanLine, lastLines, talkSheetActs, pickMove, mayGoOut } from '../talk-sheet/index.js';

const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / Math.sqrt(x * y); };

// Facts: a new one, the same one changed (version up), a different one.
const s = newSheet('dev-bench', 1000);
const v0 = s.factsV;
const f1 = addFact(s, 'the bike is a single speed', { vec: [1, 0, 0], cos });
assert.equal(f1.v, 1);
assert.ok(s.factsV > v0, 'a new fact moves the facts version');
const draftV = s.factsV;
assert.equal(staleDraft(s, draftV), false);
const f1b = addFact(s, 'the bike is a single speed with one gear', { vec: [0.99, 0.05, 0], cos });
assert.equal(f1b, f1, 'close in meaning: the same fact');
assert.equal(f1.v, 2, 'changed words: version 2');
assert.equal(s.facts.length, 1);
assert.equal(staleDraft(s, draftV), true, 'a draft from before the change is stale');
addFact(s, 'the chain slips on climbs', { vec: [0, 1, 0], cos });
assert.equal(s.facts.length, 2);
// No vectors: every fact is new; the list keeps its limit.
for (let i = 0; i < 10; i++) addFact(s, `fact ${i}`);
assert.equal(s.facts.length, LIMITS.facts);
// A correction makes every earlier draft stale.
const d2 = s.factsV;
addCorrection(s, 'I told you it has no gears');
assert.equal(staleDraft(s, d2), true);
assert.equal(staleDraft(s, NaN), false, 'no draft version: never stale');

// Topics: shift puts the old one on the stack, back brings it back (nearest by meaning).
const t = newSheet('dev-bench');
setTopic(t, 'bike chain slipping', [1, 0]);
addFact(t, 'the bike is a single speed');
shiftTopic(t);
assert.equal(t.topic, '');
assert.equal(t.facts.length, 0);
assert.equal(t.earlier[0].topic, 'bike chain slipping');
setTopic(t, 'car tyres', [0, 1]);
assert.equal(resumeTopic(t, { vec: [0.9, 0.1], cos }), true);
assert.equal(t.topic, 'bike chain slipping');
assert.equal(t.facts[0].text, 'the bike is a single speed');
assert.equal(t.earlier[0].topic, 'car tyres', 'the topic left is now on the stack');

// render: fixed order, empty blocks left out, facts numbered.
const r = newSheet('x');
assert.equal(render(r), '');
setTopic(r, 'bike');
addFact(r, 'single speed');
setQuestion(r, 'why the chain slips');
noteSaid(r, 'Change the cassette.');
addCorrection(r, 'it has no gears');
const block = render(r);
const order = ['Topic:', 'What he told you', 'His open question:', 'What you said last:', 'Where he corrected you:'].map((k) => block.indexOf(k));
assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), 'blocks in the fixed order');
assert.match(block, /1\. single speed/);

// The move from scores: sure only when it wins by the bar.
assert.deepEqual(moveFromScores([]).move, '');
const m1 = moveFromScores([{ cls: 'fix_my_mistake', s: 0.72 }, { cls: 'answer', s: 0.6 }], { over: 0.02 });
assert.equal(m1.move, 'fix_my_mistake'); assert.equal(m1.sure, true);
const m2 = moveFromScores([{ cls: 'answer', s: 0.61 }, { cls: 'smart_model', s: 0.6 }], { over: 0.02 });
assert.equal(m2.move, 'answer'); assert.equal(m2.sure, false, 'a close call is unsure');

// The command line: one line or several, unknown moves ignored, values kept in his language.
const c = parseCommand('MOVE fix_my_mistake; TOPIC bike chain slipping; FACT the bike is a single speed; FACT the chain slips on climbs; QUESTION why the chain slips on climbs');
assert.equal(c.move, 'fix_my_mistake');
assert.equal(c.topic, 'bike chain slipping');
assert.deepEqual(c.facts, ['the bike is a single speed', 'the chain slips on climbs']);
assert.equal(c.question, 'why the chain slips on climbs');
assert.equal(parseCommand('MOVE dance; FACT none').move, '');
assert.deepEqual(parseCommand('MOVE dance; FACT none').facts, []);
const g = parseCommand('```\nMOVE: smart_model\nTOPIC: πισίνα\nQUESTION: τι γίνεται με τα πλακάκια\n```');
assert.equal(g.move, 'smart_model'); assert.equal(g.topic, 'πισίνα');
assert.ok(MOVES.every((mv) => commandPrompt('', '', 'x').includes(mv)), 'the command prompt names every move');

// The brief: fixed lead, the sheet, his line, the move's rule, in that order.
const b = buildBrief({ sheet: r, line: 'I said it is a single speed', move: 'fix_my_mistake', day: 'Thu Dec 03 2026' });
const bi = ['You are PAN', 'Today is Thu Dec 03 2026', 'The talk so far', 'He just said:', RULES.fix_my_mistake].map((k) => b.indexOf(k));
assert.ok(bi.every((x, i) => x >= 0 && (i === 0 || x > bi[i - 1])), 'brief parts in order');
assert.ok(buildBrief({ sheet: newSheet('y'), line: 'hi', move: 'nope' }).includes(RULES.answer), 'unknown move: the answer rule');
const bt = buildBrief({ sheet: r, line: 'x', move: 'answer', talk: ['You: a', 'PAN: b'].join('\n') });
assert.ok(bt.indexOf('The talk so far') < bt.indexOf('The last lines of the talk:') && bt.indexOf('The last lines of the talk:') < bt.indexOf('He just said:'), 'the talk word for word between the sheet and his line');
assert.match(buildBrief({ sheet: r, line: 'x', move: 'answer', redo: 'single speed' }), /went against what he told you \(single speed\)/);

// The check's answer.
assert.deepEqual(parseCheck('NO', 2), { bad: false, fact: 0 });
assert.deepEqual(parseCheck('YES 1', 2), { bad: true, fact: 1 });
assert.deepEqual(parseCheck('Yes, fact 2.', 2), { bad: true, fact: 2 });
assert.deepEqual(parseCheck('YES 9', 2), { bad: true, fact: 0 }, 'a number out of range names no fact');
assert.deepEqual(parseCheck('', 2), { bad: false, fact: 0 });
assert.match(checkPrompt([{ text: 'single speed' }], 'Change the cassette'), /1\. single speed/);
assert.equal((await contradicts({ facts: [], reply: 'x', ask: async () => 'YES 1' })).bad, false, 'no facts: nothing to check');
assert.equal((await contradicts({ facts: [{ text: 'a' }], reply: 'x', ask: async () => 'YES 1' })).bad, true);
assert.equal((await contradicts({ facts: [{ text: 'a' }], reply: 'x', ask: async () => { throw new Error('down'); } })).bad, false, 'a broken check lets the reply stand');
assert.equal((await contradicts({ facts: [{ text: 'a' }], reply: 'x', ask: () => new Promise(() => {}), timeoutMs: 20 })).timedOut, true);

// The history helpers.
assert.equal(lastPanLine('You: hi\nPAN: Hello there.\nYou: how far is it'), 'Hello there.');
assert.equal(lastPanLine('You: hi'), '');
assert.equal(lastLines('Recent conversation:\nYou: a\nPAN: b\nYou: c', 2), 'PAN: b\nYou: c');

// When the program answers itself: a talk move, acting, and sure from the pair (no command line at turn time).
const said = newSheet('z'); noteSaid(said, 'Change the cassette.');
assert.equal(talkSheetActs({ mode: 'act', sure: true, move: 'fix_my_mistake', sheet: said }), true);
assert.equal(talkSheetActs({ mode: 'act', sure: false, move: 'fix_my_mistake', sheet: said }), false, 'not sure: the usual roads');
assert.equal(talkSheetActs({ mode: 'shadow', sure: true, move: 'fix_my_mistake', sheet: said }), false, 'shadow acts on nothing');
assert.equal(talkSheetActs({ mode: 'act', sure: true, move: 'answer', sheet: said }), false, 'answer stays with the usual roads');
assert.equal(talkSheetActs({ mode: 'act', sure: true, move: 'repeat', sheet: newSheet('w') }), false, 'nothing said yet: nothing to repeat');

// The reader: his line with ΠAN's last line (by pair), alone (by reader), and the labels without it.
assert.equal(pairText('Try a new  cassette.', 'it is a single speed'), 'PAN: Try a new cassette.\nHe: it is a single speed');
assert.equal(readerFeatures([1, 0], [0.5, 0.5]).length, 6);
assert.deepEqual(readerFeatures([1, 0], null).slice(2), [0, 0, 0, 0], 'no line from ΠAN: those features are zero');
// A made-up two move reader: move a when his line points one way, b when it points the other.
const rd = { moves: ['fix_my_mistake', 'repeat'], dim: 6, b: [0, 0], W: [[4, 0, 0, 0, 0, 0], [-4, 0, 0, 0, 0, 0]] };
const sc = readerScores(rd, [1, 0], [0, 1]);
assert.equal(sc[0].cls, 'fix_my_mistake');
assert.ok(Math.abs(sc[0].s + sc[1].s - 1) < 1e-9, 'odds add up to one');
assert.equal(readerScores(rd, [1, 0, 0], null), null, 'a vector of the wrong size: no odds');
assert.equal(pickMove({ lineVec: [1, 0], panVec: [0, 1], reader: rd }).by, 'pair');
assert.equal(pickMove({ lineVec: [1, 0], panVec: [0, 1], reader: rd }).move, 'fix_my_mistake');
assert.equal(pickMove({ lineVec: [-1, 0], panVec: null, reader: rd }).move, 'repeat');
assert.equal(pickMove({ lineVec: [-1, 0], panVec: null, reader: rd }).by, 'reader');
assert.equal(pickMove({ lineVec: [-1, 0], panVec: null, reader: rd }).sure, true, 'far apart: sure');
const refsL = [{ v: [1, 0], cls: 'answer' }, { v: [0, 1], cls: 'repeat' }];
const cosT = (a, b) => (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b));
assert.equal(pickMove({ lineVec: [1, 0.1], reader: null, lineRefs: refsL, cos: cosT }).by, 'line', 'no reader: the nearest labelled line');
assert.equal(pickMove({ lineVec: [1, 0.1], reader: null, lineRefs: refsL, cos: cosT }).move, 'answer');
assert.equal(pickMove({ lineVec: null, reader: rd, lineRefs: refsL, cos: cosT }).by, 'none');

// Who may plan a line: only a private one stays home.
assert.equal(mayGoOut('world'), true);
assert.equal(mayGoOut('talk'), true);
assert.equal(mayGoOut('his'), false);
assert.equal(mayGoOut(undefined), false, 'unread: stays home');

// A fact or correction from a private line stays on the hub: left out of the outside sheet.
const priv = newSheet('p');
addFact(priv, 'the garden hose is brand new');
addFact(priv, 'his blood test is on Friday', { home: true });
addCorrection(priv, 'no, the test is on Friday', { home: true });
assert.ok(render(priv).includes('Friday'), 'the hub model sees everything');
assert.ok(!render(priv, { outside: true }).includes('Friday'), 'a smart model off the hub does not');
assert.ok(render(priv, { outside: true }).includes('brand new'));

assert.equal(talkSheetActs(null), false);

console.log('talk-sheet tests passed');
process.exit(0);

// Topics on every turn and reports that take the whole topic (talk-topics.js), the owner Nov 28.
// Usage: node service/src/__tests__/talk-topics.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-topics-'));
process.env.PAN_DEV = '1';
const { topicLabel, followsByForm, sameTopic, markTopic, turnsForReport, WHOLE_TALK, TOPIC_GAP_MS } = await import('../talk-topics.js');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

ok(topicLabel('When is the next full moon?') === 'next full moon', topicLabel('When is the next full moon?'));
ok(topicLabel('Why?') === 'talk', 'no words, plain talk');
for (const q of ['Why?', 'Is that a good day for it?', 'And then what?', 'really', 'Hey Pan, so what about tomorrow']) ok(followsByForm(q), `follows: ${q}`);
for (const q of ['What do you think about electric cars these days?', 'Set a timer for three minutes please']) ok(!followsByForm(q), `new: ${q}`);

// Made up vectors: two directions for two topics.
const A = Float32Array.from([1, 0, 0]), A2 = Float32Array.from([0.9, 0.3, 0]), B = Float32Array.from([0, 1, 0]);
const at = 1_800_000_000_000;
const prev = { centroid: A, lastVec: A, lastAt: at };
ok(sameTopic(prev, A2, 'What season is best for catching trout in rivers', at + 60_000), 'close in meaning');
ok(!sameTopic(prev, B, 'Set a timer for three minutes please now', at + 60_000), 'far in meaning');
ok(!sameTopic(prev, A2, 'What season is best for catching trout in rivers', at + TOPIC_GAP_MS + 1), 'a gap starts a new topic');
ok(sameTopic(prev, B, 'Why?', at + 30_000), 'a short follow up stays');

// markTopic with a stand in embedder.
const vecs = { moon: A, fish: A2, timer: B };
const emb = async (t) => (/timer/i.test(t) ? vecs.timer : /fish|trout/i.test(t) ? vecs.fish : vecs.moon);
const t1 = await markTopic('dev1', 'When is the next full moon?', { at, embedFn: emb });
const t2 = await markTopic('dev1', 'Is that a good night to go fishing for trout?', { at: at + 10_000, embedFn: emb });
const t3 = await markTopic('dev1', 'Set a timer for three minutes please', { at: at + 20_000, embedFn: emb });
ok(t1.new && t2.id === t1.id && t3.id !== t1.id && t3.new, `topics ${t1.id} ${t2.id} ${t3.id}`);

// Reports: the whole topic, or the whole talk.
const turns = [
  { at: at - 3600_000, he_said: 'old talk', topic: { id: 'x' } },
  { at, he_said: 'moon 1', topic: { id: 'm' } },
  { at: at + 10_000, he_said: 'moon 2', topic: { id: 'm' } },
  { at: at + 20_000, he_said: 'fish 1', topic: { id: 'f' } },
  { at: at + 30_000, he_said: 'fish 2', topic: { id: 'f' } },
  { at: at + 40_000, he_said: 'fish 3', topic: { id: 'f' } },
  { at: at + 50_000, he_said: 'fish 4, not marked yet' },
];
const now = at + 60_000;
const topic = turnsForReport(turns, 'that answer was wrong', { now });
ok(topic.map((t) => t.he_said).join('|') === 'fish 1|fish 2|fish 3|fish 4, not marked yet', topic.map((t) => t.he_said).join('|'));
const whole = turnsForReport(turns, 'everything we just talked about', { now });
ok(whole.length === 6 && whole[0].he_said === 'moon 1', 'whole talk since the last gap');
ok(WHOLE_TALK.test('Create a report about everything we just talked about'), 'everything');
ok(!WHOLE_TALK.test('Report that the answer was slow'), 'not everything');

console.log(`${n} passed`);
process.exit(0);

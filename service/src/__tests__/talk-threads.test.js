// Talk threads (talk-threads.js, board 1143). Made-up lines only. No embedding model here: the
// vectors come back empty and topics split by words alone, which is what these check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-threads-'));
process.env.PAN_OLLAMA_URL = 'http://127.0.0.1:9';   // nothing listens: no vectors
const { reachesBack, reachFromMargin, REACH_STRONG, REACH_WEAK, ingestBench, benchThreads, threadBlock, dropBench } = await import('../talk-threads.js');

// Board 1292: reaching back is read by meaning (reach-labels.json); the bars are set from
// evals/reach/reach_bench.mjs on the hub's embedder. Here only the pure part, and that a line with
// no embedder reaches back to nothing (it never throws and never guesses).
test('reach back: the margin decides, and no embedder means no reach', async () => {
  assert.equal(reachFromMargin(REACH_STRONG), 'strong');
  assert.equal(reachFromMargin((REACH_STRONG + REACH_WEAK) / 2), 'weak');
  assert.equal(reachFromMargin(REACH_WEAK - 0.001), null);
  assert.equal(reachFromMargin(null), null);
  assert.equal(await reachesBack('What did you pick for dinner?', { waitMs: 200 }), null);
});

test('a bench talk splits where the topic changes and keeps ΠAN\'s own words', async () => {
  const dev = 'unit-talk-bench';
  dropBench(dev);
  const lines = [
    ['User', 'I need a name for my new sailing boat.'], ['PAN', 'How about Salt Whisper? It sounds calm.'],
    ['User', 'Salt Whisper for the boat, I like it.'], ['PAN', 'Good, it suits a small sailing boat.'],
    ['User', 'Different question, what should I cook for dinner tonight?'], ['PAN', 'Try lemon garlic pasta. Quick and bright.'],
    ['User', 'Do I need fresh garlic for the pasta?'], ['PAN', 'Fresh is better, but jarred works.'],
  ];
  const r = await ingestBench(dev, lines);
  assert.equal(r.exchanges, 4);
  const th = benchThreads(dev);
  assert.equal(th.length, 2);
  assert.ok(th[0].claims.some((c) => c.includes('Salt Whisper')));
  const block = threadBlock({ thread: th[0], lines: th[0].lines });
  assert.match(block, /Earlier in this talk/);
  assert.match(block, /PAN: How about Salt Whisper/);
  // Fed again with more lines: only the new ones are placed
  const again = await ingestBench(dev, [...lines, ['User', 'And the dessert after the pasta?'], ['PAN', 'A lemon tart would match.']]);
  assert.equal(again.added, 1);
});

test('bench ingest refuses a device that is not a bench one', async () => {
  await assert.rejects(() => ingestBench('pixel-10-pro', [['User', 'hi'], ['PAN', 'hello']]));
});

test('a model reply cut to a topic name, or nothing', async () => {
  const { cleanName } = await import('../talk-threads.js');
  assert.equal(cleanName('"A name for the boat."'), 'a name for the boat');
  assert.equal(cleanName('Topic: Dinner for tonight\nmore'), 'dinner for tonight');
  assert.equal(cleanName('[AMBIENT]'), '');
  assert.equal(cleanName('This conversation is about many different things that he wants to talk about today'), '');
});

test('names keep their acronyms', async () => {
  const { cleanName } = await import('../talk-threads.js');
  assert.equal(cleanName('GPS navigation failure'), 'GPS navigation failure');
  assert.equal(cleanName("AI's favorite movie"), "AI's favorite movie");
});

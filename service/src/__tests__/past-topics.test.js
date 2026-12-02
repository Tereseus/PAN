// Past talks and what ΠAN could add (past-topics.js, talk-topics.js, routes/intuition.js mindNow;
// board 434/441). Usage: node service/src/__tests__/past-topics.test.js
import { mkdtempSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-past-topics-'));
process.env.PAN_DEV = '1';
process.env.PAN_NO_FAULT_WATCH = '1';
const assert = (await import('node:assert/strict')).default;
const P = await import('../past-topics.js');
const { markTopic } = await import('../talk-topics.js');

// Made-up meanings: unit vectors on a few axes, so cosines are known.
const DIM = 8;
const axis = (i, j = null, w = 0) => { const v = new Float32Array(DIM); v[i] = 1; if (j != null) { v[j] = w; } const n = Math.hypot(...v); return v.map((x) => x / n); };
const fishing = axis(0), fishing2 = axis(0, 1, 0.3), moon = axis(2), taxes = axis(4);
const vecs = new Map([['when does the fishing season open', fishing], ['what bait for bream', fishing2],
  ['next full moon', moon], ['πότε ανοίγει το ψάρεμα', fishing2], ['my tax form', taxes]]);
const embedFn = async (t) => vecs.get(t) || null;

const day = 24 * 3600_000, t0 = Date.UTC(2026, 10, 28, 18);
// Day 1: a talk on fishing, then one on the moon (which ends the fishing topic and keeps it).
await markTopic('phone-a', 'when does the fishing season open', { at: t0, embedFn });
await markTopic('phone-a', 'what bait for bream', { at: t0 + 30_000, embedFn });
await markTopic('phone-a', 'next full moon', { at: t0 + 20 * 60_000, embedFn });
assert.ok(existsSync(join(process.env.PAN_DATA_DIR, 'past-topics.json')), 'the ended topic is kept on disk');
assert.equal(P.couldAdd().length, 0, 'nothing to add on the same day');

// Days later, in Greek, the same subject: found by meaning.
P._reset();   // as after a restart: read back from the file
await markTopic('phone-a', 'πότε ανοίγει το ψάρεμα', { at: t0 + 4 * day, embedFn });
const finds = P.couldAdd();
assert.equal(finds.length, 1, 'a past talk on the same subject is found');
assert.equal(finds[0].past.first, 'when does the fishing season open');
assert.ok(finds[0].past.score >= P.RELATED_BAR);

// An unrelated new topic finds nothing; a line that is not his is never kept or matched.
await markTopic('phone-a', 'my tax form', { at: t0 + 4 * day + 20 * 60_000, embedFn });
assert.equal(P.couldAdd().length, 1);
await markTopic('phone-b', 'when does the fishing season open', { at: t0 + 5 * day, embedFn, his: false });
assert.equal(P.couldAdd().length, 1, 'other voices add nothing');

// Too recent: under 6 hours old is the same talk, not a past one.
assert.equal(P.relatedPast(fishing, { now: t0 + 3600_000 }), null);

// The route's shape for the app.
const { mindNow } = await import('../routes/intuition.js');
const m = mindNow({ deliberation: { verdict: 'suppress', thought: 'Nothing pressing' }, finds: P.couldAdd(),
  said: [{ id: 7, created_at: '2026-12-02 13:04:56', candidate_id: 'state:not_ok', speak: 'Want a hand?', reason: 'assumption=not_ok', status: 'delivered' }] });
assert.equal(m.thinking.verdict, 'suppress');
assert.equal(m.said_lately[0].said, 'Want a hand?');
assert.ok(Number.isFinite(m.said_lately[0].at));
assert.equal(m.could_add.length, 1);
console.log('past-topics: all passed');
process.exit(0);

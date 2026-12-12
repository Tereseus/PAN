// Board 1342 step 2: reading his holds back from the phone's log lines, and scoring a learnt wait on them.
// Pure: made-up log rows, no hub, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdsFrom, replay, waitFrom, gapTable, commitKind, RULES, constant } from '../evals/sentencepause/pace-lib.mjs';

let id = 0;
const rowsOf = (lines, device = 'phone-test') => lines.map((m) => ({ id: ++id, device_id: device, message: m.startsWith('Build:') ? m : `[STT] ${m}` }));

// One hold he went on after a late look (quiet at least 650 + 120 ms, not as long as the next look),
// one he went on after early, and one sent when the wait ran out.
const DAY = [
  'smart-turn p=0.02 in 130ms',
  'holding, sounds unfinished p=0.02: ...AND THEN WE WENT TO THE',
  'pace: fixed 1400ms, his pauses say 900ms (40 pauses)',
  'smart-turn p=0.03 in 120ms (between looks, 420ms quiet)',
  'smart-turn p=0.05 in 120ms (between looks, 620ms quiet)',
  'smart-turn p=0.04 in 120ms',
  // he goes on: a new pause, a new candidate look and hold
  'smart-turn p=0.01 in 140ms',
  'holding, sounds unfinished p=0.01: ...THE HARBOUR AND THE',
  'pace: fixed 1400ms, his pauses say 900ms (41 pauses)',
  // he goes on before any look in between
  'smart-turn p=0.20 in 140ms',
  'holding, sounds unfinished p=0.20: ...BOATS WERE ALL',
  'pace: fixed 1400ms, his pauses say 900ms (42 pauses)',
  'smart-turn p=0.04 in 120ms (between looks, 420ms quiet)',
  'smart-turn p=0.05 in 120ms (between looks, 620ms quiet)',
  'smart-turn p=0.04 in 120ms',
  'smart-turn p=0.04 in 120ms (between looks, 1001ms quiet)',
  'smart-turn p=0.30 in 120ms (between looks, 1220ms quiet)',
  'commit after 1420ms p=0.04',
];

test('holds are bracketed by the looks around them', () => {
  const h = holdsFrom(rowsOf(DAY), { slowLookMs: 160 });
  assert.equal(h.length, 3);
  assert.deepEqual(h.map((x) => x.end), ['resumed', 'resumed', 'commit']);
  // first: quiet through the late look (launched once the 620 look finished at 740, 120 ms long)
  assert.equal(h[0].lo, 860);
  assert.ok(h[0].hi > h[0].lo && h[0].hi <= 1400);
  assert.equal(h[0].learnt, 900);
  // second: no look between, so between the first look and the next one
  assert.equal(h[1].lo, 200 + 140);
  assert.equal(h[1].hi, 200 + 200 + 160 + 32);
  assert.equal(h[2].n, 1420);
  assert.equal(commitKind(h[2]), 'ran_out');
});

test('a commit far shorter than the quiet already heard belongs to a later pause', () => {
  const h = holdsFrom(rowsOf([
    'holding, sounds unfinished p=0.10: ...IF YOU COULD',
    'smart-turn p=0.03 in 120ms (between looks, 420ms quiet)',
    'smart-turn p=0.99 in 120ms',
    'commit after 260ms p=0.99',
  ]), { slowLookMs: 160 });
  assert.equal(h[0].end, 'resumed');
});

test('exact pause lengths from the new log lines win over the bracket', () => {
  const h = holdsFrom(rowsOf([
    'holding, sounds unfinished p=0.10: ...SO WHAT I MEANT WAS',
    'smart-turn p=0.03 in 120ms (between looks, 420ms quiet)',
    'pace: he went on after 733ms, held as unfinished',
    'holding, sounds unfinished p=0.10: ...AND ALSO THE',
    'commit after 1405ms',
    'pace: he went on 1650ms after an unfinished line was sent',
  ]), { slowLookMs: 160 });
  assert.deepEqual([h[0].lo, h[0].hi, h[0].exact], [733, 733, 733]);
  assert.equal(h[1].wentOnAfter, 1650);
});

test('a short wait cuts him off where he went on late; today\'s wait does not', () => {
  const holds = holdsFrom(rowsOf(DAY), { slowLookMs: 160 });
  const fixed = replay(holds, RULES.fixed);
  assert.equal(fixed.cut + fixed.cut_maybe, 0);
  assert.equal(fixed.ran_out, 1);
  const short = replay(holds, constant(900));
  assert.equal(short.cut, 0);           // he was quiet 860 ms for sure, maybe more: not sure at 900
  assert.equal(short.cut_maybe, 1);
  assert.equal(short.sooner_ms, 500);   // the line sent at 1.4 s goes at 0.9 s
  const shorter = replay(holds, constant(800));
  assert.equal(shorter.cut, 1);
});

test('the learnt wait from holds needs 30 of them, then follows them', () => {
  assert.equal(waitFrom(Array(29).fill(500)), null);
  assert.equal(waitFrom(Array(30).fill(500)), 900);
  assert.equal(waitFrom([...Array(26).fill(500), 1100, 1100, 1100, 1100]), 1250);
  // Until there are 30 holds the rule keeps today's wait.
  const holds = holdsFrom(rowsOf(DAY), { slowLookMs: 160 });
  assert.equal(replay(holds, RULES.holdsLearnt).wait_ms.p90, 1400);
});

test('lines of two devices do not mix, and a new build ends a hold', () => {
  const rows = [...rowsOf(['holding, sounds unfinished: ...WE COULD'], 'phone-a'), ...rowsOf(['smart-turn p=0.02 in 120ms (between looks, 420ms quiet)'], 'phone-b'),
    ...rowsOf(['Build: versionCode=1 versionName=0.0.1'], 'phone-a')];
  const h = holdsFrom(rows, { slowLookMs: 160 });
  assert.equal(h.length, 1);
  assert.equal(h[0].end, 'other');
  assert.equal(gapTable(h)[0].of, 0);
});

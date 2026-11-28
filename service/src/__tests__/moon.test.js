// Moon phases worked out by code (moon.js) and said with no model (tools.js plainMoonAnswer).
// Usage: node service/src/__tests__/moon.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-moon-'));
process.env.PAN_DEV = '1';
const moon = await import('../moon.js');
const { plainMoonAnswer, buildToolBlocks } = await import('../tools.js');
const { outLoud, keepFigures } = await import('../sums.js');
const { CODE_PATHS } = await import('../turn-parts.js');

const MIN = 60000, DAY = 86400000;

// ---- Meeus, Astronomical Algorithms, Example 49.a: the new moon of 1977 February -----------
// k = -283, JDE = 2443192.65118 = 1977 Feb 18, 3h37m42s TD.
assert.equal(moon.phaseJDE(-283).toFixed(5), '2443192.65118', 'Meeus 49.a JDE');
const feb1977 = moon.nextPhase(Date.UTC(1977, 1, 10), 'new');
assert.equal(feb1977.k, -283);
// UT is TD less about 48 s in 1977: 3:36:54 UT.
assert.ok(Math.abs(feb1977.ms - Date.UTC(1977, 1, 18, 3, 36, 54)) < MIN, 'Meeus 49.a in UT: ' + new Date(feb1977.ms).toISOString());

// ---- published phase times, 2024 to 2026 (UTC, to the minute; each one an eclipse date) ------
const KNOWN = [
  ['new',  '2024-04-08T18:21Z'],   // total solar eclipse, North America
  ['full', '2024-03-25T07:00Z'],   // penumbral lunar eclipse
  ['full', '2024-09-18T02:34Z'],   // partial lunar eclipse
  ['new',  '2024-10-02T18:49Z'],   // annular solar eclipse
  ['full', '2025-03-14T06:55Z'],   // total lunar eclipse
  ['new',  '2025-03-29T10:58Z'],   // partial solar eclipse
  ['full', '2025-09-07T18:09Z'],   // total lunar eclipse
  ['new',  '2026-02-17T12:01Z'],   // annular solar eclipse
  ['full', '2026-03-03T11:38Z'],   // total lunar eclipse
  ['new',  '2026-08-12T17:37Z'],   // total solar eclipse, Spain
];
for (const [phase, iso] of KNOWN) {
  const want = Date.parse(iso);
  const got = moon.nextPhase(want - 5 * DAY, phase).ms;
  assert.ok(Math.abs(got - want) <= 2 * MIN, `${phase} ${iso}: got ${new Date(got).toISOString()}`);
  assert.equal(moon.prevPhase(want + 5 * DAY, phase).ms, got, `${phase} ${iso} from after`);
}

// Phases come in order and about 29.53 days apart.
let t = Date.UTC(2026, 0, 1);
for (let i = 0; i < 24; i++) {
  const a = moon.nextPhase(t, 'full').ms, b = moon.nextPhase(a, 'full').ms;
  assert.ok(b - a > 29.2 * DAY && b - a < 29.9 * DAY, 'lunation length');
  t = a;
}

// ---- how much is lit -------------------------------------------------------------------------
const full = Date.parse('2025-09-07T18:09Z'), nu = Date.parse('2024-04-08T18:21Z');
assert.ok(moon.illumination(full) > 0.99, 'full is lit');
assert.ok(moon.illumination(nu) < 0.01, 'new is dark');
const fq = moon.nextPhase(nu, 'first').ms;
assert.ok(Math.abs(moon.illumination(fq) - 0.5) < 0.03, 'first quarter is half lit');
assert.equal(moon.moonNow(full).phase, 'full');
assert.equal(moon.moonNow(nu + 4 * DAY).name, 'waxing crescent');
assert.equal(moon.moonNow(fq + 4 * DAY).name, 'waxing gibbous');
assert.equal(moon.moonNow(full + 4 * DAY).name, 'waning gibbous');
assert.equal(moon.moonNow(moon.nextPhase(full, 'last').ms + 3 * DAY).name, 'waning crescent');

// ---- the question ----------------------------------------------------------------------------
const ASKS = {
  'Hey Pan, when is the next full moon?': ['full', 'next'],
  'when is the full moon': ['full', 'next'],
  'when was the last full moon': ['full', 'last'],
  'is it a full moon tonight': ['full', 'is'],
  'is tonight a full moon': ['full', 'is'],
  'is the moon full tonight': ['full', 'is'],
  'when is the next new moon': ['new', 'next'],
  'when was the last new moon': ['new', 'last'],
  'when is the next half moon': ['quarter', 'next'],
  'when is the next quarter moon': ['quarter', 'next'],
  'when is the first quarter moon': ['first', 'next'],
  'when is the last quarter moon': ['last', 'next'],
  'what phase is the moon': ['now', 'now'],
  "what's the moon tonight": ['now', 'now'],
  'what is the moon like tonight': ['now', 'now'],
  'moon phase': ['now', 'now'],
  'how full is the moon': ['now', 'now'],
  'is the moon waxing or waning': ['now', 'now'],
  'how many days until the full moon': ['full', 'next'],
};
for (const [q, [kind, when]] of Object.entries(ASKS)) {
  const a = moon.moonAsk(q);
  assert.ok(a, 'asks: ' + q);
  assert.deepEqual([a.kind, a.when], [kind, when], q);
}
for (const q of ['play the moonlight sonata', 'we went on our honeymoon', 'when is the next blood moon',
  'when is the harvest moon', 'is there a lunar eclipse tonight', 'I saw a full moon yesterday',
  'full moon party in thailand', 'the moon is beautiful', 'fly me to the moon', 'when did we land on the moon',
  'half moon bay weather', 'what time is it in New York', 'moonshine']) {
  assert.equal(moon.moonAsk(q), null, 'not a moon ask: ' + q);
}

// ---- the answer, at a fixed moment (Nov 28 2026, 10:00 in New York) --------------------------
const NOW = Date.parse('2026-11-28T15:00:00Z');
const TZ = 'America/New_York';
const say = (q) => moon.moonSentences(moon.moonAsk(q), NOW, TZ);
// Each sentence must follow from the algorithm's own times, in the zone.
const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...o }).format(new Date(Math.round(ms / MIN) * MIN));
const nextFull = moon.nextPhase(NOW, 'full').ms, lastFull = moon.prevPhase(NOW, 'full').ms;
assert.deepEqual(say('when is the next full moon'),
  [`The next full moon is on ${fmt(nextFull, { weekday: 'long', month: 'long', day: 'numeric' })}, at ${fmt(nextFull, { hour: 'numeric', minute: '2-digit' })}`]);
assert.deepEqual(say('when was the last full moon'),
  [`The last full moon was on ${fmt(lastFull, { weekday: 'long', month: 'long', day: 'numeric' })}`]);
assert.match(say('what phase is the moon')[0], /^Tonight the moon is a waning gibbous, about \d+ percent lit$/);
const isIt = say('is it a full moon tonight');
assert.match(isIt[0], /^No, tonight the moon is a waning gibbous/);
assert.match(isIt[1], /^The next full moon is on /);
assert.equal(say('is it a full moon tonight').length, 2);
assert.match(moon.moonSentences(moon.moonAsk('is it a full moon tonight'), full, TZ)[0], /^Yes, tonight is a full moon, about (99|100) percent lit$/);
assert.match(say('when is the next half moon')[0], /^The next half moon, the (first|last) quarter, is on /);
// The year is said when the date is in another year.
assert.match(moon.moonSentences(moon.moonAsk('when is the next new moon'), Date.parse('2026-12-29T12:00Z'), TZ)[0], /, 2027, at /);
// Asked the day of it, after it came: both.
const after = moon.moonSentences(moon.moonAsk('when is the next full moon'), full + 30 * MIN, 'UTC');
assert.match(after[0], /^The full moon was today, at 6:09 PM$/);
assert.match(after[1], /^The next full moon is on /);

// ---- the block, the model held to it, and the plain answer by code ---------------------------
const block = moon.moonBlock(moon.moonAsk('when is the next full moon'), NOW, TZ);
assert.match(block, /^\nMOON - /);
assert.deepEqual(outLoud(block), say('when is the next full moon'));
// A model reply that gives another date is put back to the code's words.
const wrong = JSON.stringify({ intent: 'query', response: 'Next is Saturday, 28 November 2026.' });
assert.equal(JSON.parse(keepFigures(wrong, outLoud(block)).text).response, say('when is the next full moon')[0] + '.');

const spoken = say('when is the next full moon')[0] + '.';
for (const q of ['Hey Pan, when is the next full moon?', 'when is the next full moon', 'Pan when is the full moon']) {
  assert.equal(plainMoonAnswer(q, block), spoken, q);
}
for (const q of ['when is the next full moon and what is the weather', 'when is the next full moon, remind me to take photos',
  'I want to go out and take photos under the stars somewhere far from the city when is the next full moon', 'what time is it in New York']) {
  assert.equal(plainMoonAnswer(q, block), '', 'model says it: ' + q);
}
assert.equal(plainMoonAnswer('when is the next full moon', ''), '', 'no block, no answer');
const twoSums = block + '\nSUM - done by code.\n- 2 + 2 = 4. Out loud: "two plus two is four"\n';
assert.equal(plainMoonAnswer('when is the next full moon', twoSums), '', 'another sum on the line: the model says both');
const nowBlock = moon.moonBlock(moon.moonAsk("what's the moon tonight"), NOW, TZ);
assert.match(plainMoonAnswer("Hey Pan, what's the moon tonight?", nowBlock), /^Tonight the moon is a waning gibbous, about \d+ percent lit\.$/);

// The registered tool: live, and its block reaches the plain answer.
const live = await buildToolBlocks('when is the next full moon', {}, { detail: true, liveOnly: true });
assert.equal(live.live, true, 'moon tool is live');
assert.match(live.text, /\nMOON - /);
assert.match(plainMoonAnswer('when is the next full moon', live.text), /^The next full moon is (?:on|today|tomorrow)/);
assert.equal(await buildToolBlocks('we went on our honeymoon', {}), '', 'no tool for honeymoon');

assert.ok(CODE_PATHS.has('moon'), 'moon is a code path');

console.log('moon: all ok');
process.exit(0);

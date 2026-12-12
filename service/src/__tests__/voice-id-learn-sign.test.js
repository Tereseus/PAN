// His voice profile learns only from lines that are his by another sign (voice-id.js
// mayLearnWearer, board 1102 step 5, Dec 10): a TV or a guest that keeps talking near his phone
// must not become "him". Made-up prints, no speaker model.
// Usage: node service/src/__tests__/voice-id-learn-sign.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const dir = mkdtempSync(join(tmpdir(), 'pan-voice-sign-'));
process.env.PAN_DATA_DIR = dir;
process.env.PAN_DEV = '1';
process.env.PAN_VOICE_PROFILE = join(dir, 'voice-profile.json');
process.env.PAN_SPK_MODEL = join(dir, 'no-model.onnx');

const DIM = 192;
let seed = 41;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
const unit = (v) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); return v.map((x) => x / n); };
const axis = (i) => Array.from({ length: DIM }, (_, k) => (k === i ? 1 : 0));
const mix = (a, b, wa) => unit(a.map((x, i) => wa * x + (1 - wa) * b[i]));
const line = (v, noise = 0.12) => unit(v.map((x) => x + rnd() * noise));

const v = await import('../voice-id.js');
const PIXEL = mix(axis(3), axis(80), 0.6);   // his voice through the phone
const TV = mix(axis(120), axis(80), 0.6);    // a TV through the same phone

let passed = 0, failed = 0;
function test(name, fn) {
  v.resetProfile();
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { failed++; console.log(`  ✗ ${name}: ${err.message}`); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

const HIS = { trust: 'self', intent: 'query', verdict: undefined, named: false, answered: true };
const ROOM = { trust: 'room', intent: 'ambient', verdict: undefined, named: false, answered: false };

test('the signs: answered or named, his own line, not someone else', () => {
  ok(v.mayLearnWearer(HIS), 'answered line of his');
  ok(v.mayLearnWearer({ trust: 'self', named: true }), 'named ΠAN');
  ok(!v.mayLearnWearer(ROOM), 'room talk');
  ok(!v.mayLearnWearer({ ...HIS, trust: 'other_voice' }), 'another voice');
  ok(!v.mayLearnWearer({ ...HIS, verdict: false }), 'voice ID said someone else');
  ok(!v.mayLearnWearer({ ...HIS, trust: 'refused' }), 'refused');
  ok(!v.mayLearnWearer({ ...HIS, trust: 'thread' }), 'a thread answer turn');
  ok(!v.mayLearnWearer({ trust: 'self', intent: 'query', answered: false, named: false }), 'no reply and not named');
  ok(!v.mayLearnWearer(null), 'no sign object');
});

test('a TV that talks more than he does never becomes him when its lines carry no sign', () => {
  for (let i = 0; i < 70; i++) v.learnWearer(line(TV), 'pixel', ROOM);
  for (let i = 0; i < 30; i++) v.learnWearer(line(PIXEL), 'pixel', HIS);
  const st = v.profileState('pixel');
  ok(st.turns === 30, `only his 30 lines in the pool, got ${st.turns}`);
  ok(v.whoseVoice(line(PIXEL), 'pixel').verdict === true, 'his line is his');
  ok(v.whoseVoice(line(TV), 'pixel').verdict !== true, 'the TV is not him');
});

test('without the sign the old way learns from every line (the caller passes no sign)', () => {
  for (let i = 0; i < 70; i++) v.learnWearer(line(TV), 'pixel');
  for (let i = 0; i < 30; i++) v.learnWearer(line(PIXEL), 'pixel');
  ok(v.profileState('pixel').turns === 100, 'every line learned');
  ok(v.whoseVoice(line(TV), 'pixel').verdict === true, 'the TV took the profile: why the sign is needed');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

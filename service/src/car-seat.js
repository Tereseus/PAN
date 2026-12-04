// Who talks in the car (the owner, Dec 4 2026): "make it come from the phone". The car's own
// screen (a head unit, here a Joying on a slow Qualcomm chip) builds ΠAN's voice at 2.3 to 3.4 s a
// sentence for about 1 s of sound, so every sentence waited 2.7 s and there was a 1.3 to 1.6 s
// silence between sentences. His Pixel builds the same in about 0.5 s. The network was not it:
// up 0.2 to 0.6 s, back under 0.2 s.
//
// Every device already asks the hub for its notes every few seconds (GET /api/v1/slack/pending).
// With that ask:
//   - a car unit sends how long it takes to build its voice (speech_ratio: build ms per second of
//     sound, the middle of its last 50 lines, tts/VoiceTiming.kt; over 1000 it cannot keep up with
//     its own voice);
//   - a phone sends the car it is in (the car's Bluetooth, accessory/AccessoryHub.kt) and whether
//     its mic is on.
// The car unit hands its voice to the phone (yield_to_phone) when it cannot keep up and one of the
// same person's phones is in a car with its mic on, heard from in the last 20 s. Then the unit turns
// its own mic off and the phone listens and talks through the car's speakers. When the phone leaves,
// is muted or stops asking, the unit takes back over: slow beats nothing. The hub never turns a
// phone's mic on.

export const SLOW_RATIO = 1000;   // build ms per second of sound: past this it cannot keep up
export const FRESH_MS = 20_000;   // a phone not heard from for this long is not there
const seen = new Map();           // person -> Map(device -> { car, listening, unit, ratio, at })

/**
 * Pure. me: the asking device's report; others: the same person's other devices' reports.
 * Returns { yield, why } for a car unit; { yield: false } for anything else.
 */
export function shouldYield(me, others, now = Date.now()) {
  if (!me?.unit) return { yield: false };
  if (!(Number(me.ratio) > SLOW_RATIO)) return { yield: false, why: me.ratio ? 'this screen keeps up' : 'no speed yet' };
  const phone = (others || []).find((o) => !o.unit && o.car && o.listening && now - o.at <= FRESH_MS);
  if (!phone) return { yield: false, why: 'no phone in the car with its mic on' };
  return { yield: true, why: `this screen takes ${(me.ratio / 1000).toFixed(1)} s to say 1 s; ${phone.name || 'the phone'} talks instead`, phone: phone.name || '' };
}

/**
 * Note a device's ask and answer for it. person: the person's id. device: its key.
 * q: the ask's query (car, listening, unit, speech_ratio, name).
 */
export function noteSeat(person, device, q = {}, now = Date.now()) {
  if (!device) return { yield: false };
  const p = String(person);
  if (!seen.has(p)) seen.set(p, new Map());
  const mine = seen.get(p);
  const me = {
    car: q.car ? String(q.car).slice(0, 80) : '',
    listening: q.listening === '1' || q.listening === true,
    unit: q.unit === '1' || q.unit === true,
    ratio: Number(q.speech_ratio) || 0,
    name: String(q.name || '').slice(0, 60),
    at: now,
  };
  const before = mine.get(device);
  mine.set(device, me);
  const others = [...mine.entries()].filter(([d]) => d !== device).map(([, v]) => v);
  const answer = shouldYield(me, others, now);
  if (me.unit && (!before || before.yielded !== answer.yield)) console.log(`[car-seat] ${device}: ${answer.yield ? 'hands its voice to the phone' : 'talks itself'} (${answer.why || ''})`);
  me.yielded = answer.yield;
  return answer;
}

export function _resetSeats() { seen.clear(); }

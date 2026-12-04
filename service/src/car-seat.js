// Who talks in the car (the owner, Dec 4 2026). The car's own screen (a head unit, here a Joying on
// a slow Qualcomm chip) builds ΠAN's voice at 2.3 to 3.4 s a sentence for about 1 s of sound, so
// every sentence waited 2.7 s and there was a 1.3 to 1.6 s silence between sentences. His Pixel
// builds the same in about 0.5 s. The network was not it: up 0.2 to 0.6 s, back under 0.2 s.
//
// Every device already asks the hub for its notes every few seconds (GET /api/v1/slack/pending).
// With that ask:
//   - a car unit sends how long it takes to build its voice (speech_ratio: build ms per second of
//     sound, the middle of its last 50 lines, tts/VoiceTiming.kt; over 1000 it cannot keep up with
//     its own voice);
//   - a phone sends the car it is in (the car's Bluetooth, accessory/AccessoryHub.kt) and whether
//     its mic is on.
//
// Setting car_seat_mode:
//   'split' (the default; the owner: "it should be using the car microphone"): the car's mic keeps
//     listening, and what ΠAN says goes to the phone, which says it through the car's speakers.
//     The unit sends each line to POST /api/v1/car/say instead of building it; the hub hands it to
//     the phone as a note, and the phone asks every second while it speaks for the car.
//   'phone': the unit turns its own mic off and the phone listens and talks (only when the phone's
//     mic is on).
//   'off': the unit does everything, as before.
// Either way only when the unit cannot keep up and one of the same person's phones is in a car and
// was heard from in the last 20 s. When the phone leaves the unit takes back over: slow beats
// nothing. The hub never turns a phone's mic on.

import { get } from './db.js';

export const SLOW_RATIO = 1000;   // build ms per second of sound: past this it cannot keep up
export const FRESH_MS = 20_000;   // a phone not heard from for this long is not there
const seen = new Map();           // person -> Map(device -> { car, listening, unit, ratio, name, at, speaker })

export function seatMode() {
  try {
    const v = String(get("SELECT value FROM settings WHERE key = 'car_seat_mode'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase();
    return ['split', 'phone', 'off'].includes(v) ? v : 'split';
  } catch { return 'split'; }
}

/**
 * Pure. me: the asking device's report; others: [device, report] of the same person's other devices.
 * For a car unit: { yield, speaker, why }: yield = turn its mic off (mode 'phone'); speaker = the
 * phone's device key that says its lines (mode 'split'). For anything else { yield: false }.
 */
export function shouldYield(me, others, now = Date.now(), mode = 'split') {
  if (!me?.unit || mode === 'off') return { yield: false };
  if (!(Number(me.ratio) > SLOW_RATIO)) return { yield: false, why: me.ratio ? 'this screen keeps up' : 'no speed yet' };
  const inCar = (others || []).filter(([, o]) => !o.unit && o.car && now - o.at <= FRESH_MS);
  const slow = `this screen takes ${(me.ratio / 1000).toFixed(1)} s to say 1 s`;
  if (mode === 'phone') {
    const p = inCar.find(([, o]) => o.listening);
    if (!p) return { yield: false, why: 'no phone in the car with its mic on' };
    return { yield: true, why: `${slow}; ${p[1].name || 'the phone'} listens and talks instead`, phone: p[0] };
  }
  const p = inCar[0];
  if (!p) return { yield: false, why: 'no phone in the car' };
  return { yield: false, speaker: p[0], why: `${slow}; ${p[1].name || 'the phone'} says its lines` };
}

/**
 * Note a device's ask and answer for it. person: the person's id. device: its key.
 * q: the ask's query (car, listening, unit, speech_ratio, name).
 * A unit gets { yield, speaker, why }; a phone that speaks for a unit gets { speaks_for_car: true }.
 */
export function noteSeat(person, device, q = {}, now = Date.now(), mode = seatMode()) {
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
  const others = [...mine.entries()].filter(([d]) => d !== device);
  if (!me.unit) {
    const speaksFor = others.some(([, o]) => o.unit && o.speaker === device && now - o.at <= FRESH_MS);
    return speaksFor ? { yield: false, speaks_for_car: true } : { yield: false };
  }
  const answer = shouldYield(me, others, now, mode);
  const state = answer.yield ? 'yield' : answer.speaker ? 'split' : 'self';
  if (!before || before.state !== state) console.log(`[car-seat] ${device}: ${state === 'yield' ? 'hands its mic and voice to the phone' : state === 'split' ? 'listens, the phone speaks' : 'talks itself'} (${answer.why || ''})`);
  me.state = state;
  me.speaker = answer.speaker || null;
  return answer;
}

/** The phone that says this unit's lines now, or null. */
export function speakerFor(person, device, now = Date.now()) {
  const me = seen.get(String(person))?.get(device);
  if (!me?.unit || !me.speaker || now - me.at > FRESH_MS) return null;
  return me.speaker;
}

export function _resetSeats() { seen.clear(); }

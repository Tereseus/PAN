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
//   'off': no hand-off: the unit keeps its own mic and speakers (Dec 5: in 'split' his replies came
//     out of the phone, not the car). Its lines may still be built on a phone that shares its
//     network with the unit (below), since they play on the car's own speakers.
//   'alone': the unit does everything itself, as before any of this.
// Either way only when the unit cannot keep up and one of the same person's phones is in a car and
// was heard from in the last 20 s. When the phone leaves the unit takes back over: slow beats
// nothing. The hub never turns a phone's mic on.
//
// Over the cable (board 1225, Dec 4): his car's Bluetooth would not pair, and the car's internet
// comes from the phone by USB tethering. A phone that tethers by USB says where it builds lines on
// that cable (tether: its address there and port, tts/TetherVoice.kt). A slow unit of the same
// person is then told to fetch each line's sound from the phone (voice_from, voice_token) and play
// it itself: the phone builds a line in about 0.5 s, the unit took 2.2 to 3.5 s. Its own mic and
// speakers stay; when the phone does not answer, the unit builds the line itself. This comes before
// 'split' (it needs no Bluetooth) and holds in every mode but 'alone'. Dec 6: also over the phone's
// Wi-Fi hotspot (the car was on it, not the cable), and in 'off', which had shut it out too.

import { randomBytes } from 'crypto';
import { get } from './db.js';

export const SLOW_RATIO = 1000;   // build ms per second of sound: past this it cannot keep up
export const FRESH_MS = 20_000;   // a phone not heard from for this long is not there
const seen = new Map();           // person -> Map(device -> { car, listening, unit, ratio, name, tether, at, speaker })
const keys = new Map();           // person -> the key a phone and a unit share for lines over the cable
const TETHER = /^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(\.\d{1,3})?:\d{2,5}$/;

/** The key a person's phone and car unit share for lines over the cable (new at each hub start). */
export function tetherKey(person) {
  const p = String(person);
  if (!keys.has(p)) keys.set(p, randomBytes(16).toString('hex'));
  return keys.get(p);
}

export function seatMode() {
  try {
    const v = String(get("SELECT value FROM settings WHERE key = 'car_seat_mode'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase();
    return ['split', 'phone', 'off', 'alone'].includes(v) ? v : 'split';
  } catch { return 'split'; }
}

/**
 * Pure. me: the asking device's report; others: [device, report] of the same person's other devices.
 * For a car unit: { yield, speaker, why }: yield = turn its mic off (mode 'phone'); speaker = the
 * phone's device key that says its lines (mode 'split'). For anything else { yield: false }.
 */
export function shouldYield(me, others, now = Date.now(), mode = 'split') {
  if (!me?.unit || mode === 'alone') return { yield: false };
  if (!(Number(me.ratio) > SLOW_RATIO)) return { yield: false, why: me.ratio ? 'this screen keeps up' : 'no speed yet' };
  const slow = `this screen takes ${(me.ratio / 1000).toFixed(1)} s to say 1 s`;
  // A phone sharing its network with this screen (USB cable or its hotspot) builds the lines and
  // this screen plays them (no Bluetooth needed).
  const cable = (others || []).find(([, o]) => !o.unit && o.tether && now - o.at <= FRESH_MS);
  if (cable) return { yield: false, voice_from: `http://${cable[1].tether}`, why: `${slow}; ${cable[1].name || 'the phone'} builds its lines over its shared network` };
  if (mode === 'off') return { yield: false, why: `${slow}; no hand-off (car_seat_mode off)` };
  const inCar = (others || []).filter(([, o]) => !o.unit && o.car && now - o.at <= FRESH_MS);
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
    tether: TETHER.test(String(q.tether || '')) ? String(q.tether) : '',
    at: now,
  };
  const before = mine.get(device);
  mine.set(device, me);
  const others = [...mine.entries()].filter(([d]) => d !== device);
  if (!me.unit) {
    // A phone on the cable gets the key the unit will send with each line.
    const key = me.tether ? { build_key: tetherKey(p) } : {};
    if (me.tether && (!before || before.tether !== me.tether)) console.log(`[car-seat] ${device}: builds lines over the cable at ${me.tether}`);
    const speaksFor = others.some(([, o]) => o.unit && o.speaker === device && now - o.at <= FRESH_MS);
    return speaksFor ? { yield: false, speaks_for_car: true, ...key } : { yield: false, ...key };
  }
  const answer = shouldYield(me, others, now, mode);
  if (answer.voice_from) answer.voice_key = tetherKey(p);
  const state = answer.yield ? 'yield' : answer.voice_from ? 'cable' : answer.speaker ? 'split' : 'self';
  if (!before || before.state !== state) console.log(`[car-seat] ${device}: ${state === 'yield' ? 'hands its mic and voice to the phone' : state === 'cable' ? 'plays lines the phone builds' : state === 'split' ? 'listens, the phone speaks' : 'talks itself'} (${answer.why || ''})`);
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

/** Whether this device of the person is a car's own screen (it says so with each ask; talk-sync.js labels). */
export function isCarUnit(person, device) {
  return !!seen.get(String(person))?.get(device)?.unit;
}

export function _resetSeats() { seen.clear(); keys.clear(); }

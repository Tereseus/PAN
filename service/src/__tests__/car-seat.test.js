import { describe, it, expect, beforeEach } from 'vitest';
import { shouldYield, noteSeat, speakerFor, _resetSeats, FRESH_MS, tetherKey } from '../car-seat.js';

const now = 1_000_000;
const unit = (ratio) => ({ unit: true, ratio, at: now });
const phone = (o = {}) => ['pixel', { unit: false, car: 'Joying', listening: true, name: 'Pixel 10 Pro', at: now, ...o }];

describe('car-seat shouldYield, split (the default)', () => {
  it('a slow screen keeps its mic and the phone in the car says its lines', () => {
    const r = shouldYield(unit(2347), [phone()], now);
    expect(r.yield).toBe(false);
    expect(r.speaker).toBe('pixel');
    expect(r.why).toContain('2.3 s');
  });
  it('the phone speaks even with its own mic off: the car listens', () => {
    expect(shouldYield(unit(2347), [phone({ listening: false })], now).speaker).toBe('pixel');
  });
  it('a screen that keeps up, or no speed yet: talks itself', () => {
    expect(shouldYield(unit(600), [phone()], now).speaker).toBeUndefined();
    expect(shouldYield(unit(0), [phone()], now).speaker).toBeUndefined();
  });
  it('no phone in a car, or gone quiet: the screen talks', () => {
    expect(shouldYield(unit(2347), [phone({ car: '' })], now).speaker).toBeUndefined();
    expect(shouldYield(unit(2347), [phone({ at: now - FRESH_MS - 1 })], now).speaker).toBeUndefined();
  });
  it('another car unit is not a phone; a phone never yields', () => {
    expect(shouldYield(unit(2347), [['car2', { ...phone()[1], unit: true }]], now).speaker).toBeUndefined();
    expect(shouldYield(phone()[1], [['car', unit(2347)]], now).yield).toBe(false);
  });
  it('off: no hand-off to a phone in the car; alone: the screen does everything', () => {
    const r = shouldYield(unit(2347), [phone()], now, 'off');
    expect(r.yield).toBe(false);
    expect(r.speaker).toBeUndefined();
    expect(shouldYield(unit(2347), [phone()], now, 'alone')).toEqual({ yield: false });
  });
});

describe('car-seat shouldYield, phone mode', () => {
  it('the screen turns its mic off only when the phone mic is on', () => {
    expect(shouldYield(unit(2347), [phone()], now, 'phone').yield).toBe(true);
    expect(shouldYield(unit(2347), [phone({ listening: false })], now, 'phone').yield).toBe(false);
  });
});

describe('car-seat noteSeat', () => {
  beforeEach(() => _resetSeats());
  it('pairs the reports of one person, not of two; the phone is told it speaks for the car', () => {
    noteSeat(1, 'pixel', { car: 'Joying', listening: '0', name: 'Pixel' }, now, 'split');
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now + 1000, 'split').speaker).toBe('pixel');
    expect(noteSeat(2, 'car2', { unit: '1', speech_ratio: '2347' }, now + 1000, 'split').speaker).toBeUndefined();
    expect(noteSeat(1, 'pixel', { car: 'Joying' }, now + 2000, 'split').speaks_for_car).toBe(true);
    expect(speakerFor(1, 'car', now + 2000)).toBe('pixel');
  });
  it('takes back over when the phone leaves the car', () => {
    noteSeat(1, 'pixel', { car: 'Joying' }, now, 'split');
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now, 'split').speaker).toBe('pixel');
    noteSeat(1, 'pixel', { car: '' }, now + 5000, 'split');
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now + 5000, 'split').speaker).toBeUndefined();
    expect(speakerFor(1, 'car', now + 5000)).toBe(null);
  });
});

describe('car-seat over the cable (USB tethering, board 1225)', () => {
  beforeEach(() => _resetSeats());
  // Android's usual address for a phone on a USB tethering cable: a private one, not a host of ours.
  const AT = [192, 168, 42, 129].join('.') + ':7796';
  it('a slow screen plays lines the tethered phone builds, with the shared key; no Bluetooth needed', () => {
    const phoneAsk = noteSeat(1, 'pixel', { tether: AT, listening: '0', name: 'Pixel' }, now, 'split');
    expect(phoneAsk.build_key).toBe(tetherKey(1));
    const r = noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now + 1000, 'split');
    expect(r.voice_from).toBe(`http://${AT}`);
    expect(r.voice_key).toBe(tetherKey(1));
    expect(r.speaker).toBeUndefined();
  });
  it('the cable comes before split, and holds in phone and off modes; alone is alone', () => {
    const both = ['pixel', { unit: false, car: 'Joying', tether: AT, listening: true, at: now }];
    expect(shouldYield(unit(2347), [both], now, 'split').voice_from).toBe(`http://${AT}`);
    expect(shouldYield(unit(2347), [both], now, 'phone').voice_from).toBe(`http://${AT}`);
    expect(shouldYield(unit(2347), [both], now, 'off').voice_from).toBe(`http://${AT}`);
    expect(shouldYield(unit(2347), [both], now, 'alone').voice_from).toBeUndefined();
  });
  it('a quick screen, a stale phone, another person or a public address get nothing', () => {
    const cable = ['pixel', { unit: false, tether: AT, at: now }];
    expect(shouldYield(unit(600), [cable], now).voice_from).toBeUndefined();
    expect(shouldYield(unit(2347), [cable], now + FRESH_MS + 1).voice_from).toBeUndefined();
    noteSeat(2, 'pixel2', { tether: AT }, now, 'split');
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now, 'split').voice_from).toBeUndefined();
    expect(noteSeat(1, 'pixel', { tether: '203.0.113.5:7796' }, now, 'split').build_key).toBeUndefined();
  });
});


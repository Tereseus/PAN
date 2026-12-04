import { describe, it, expect, beforeEach } from 'vitest';
import { shouldYield, noteSeat, _resetSeats, FRESH_MS } from '../car-seat.js';

const now = 1_000_000;
const unit = (ratio) => ({ unit: true, ratio, at: now });
const phone = (o = {}) => ({ unit: false, car: 'Joying', listening: true, name: 'Pixel 10 Pro', at: now, ...o });

describe('car-seat shouldYield', () => {
  it('a slow car screen hands over to a phone in the car with its mic on', () => {
    const r = shouldYield(unit(2347), [phone()], now);
    expect(r.yield).toBe(true);
    expect(r.why).toContain('2.3 s');
  });
  it('a screen that keeps up talks itself', () => {
    expect(shouldYield(unit(600), [phone()], now).yield).toBe(false);
  });
  it('no speed measured yet: talks itself', () => {
    expect(shouldYield(unit(0), [phone()], now).yield).toBe(false);
  });
  it('the phone muted, not in a car, or gone quiet: the screen talks', () => {
    expect(shouldYield(unit(2347), [phone({ listening: false })], now).yield).toBe(false);
    expect(shouldYield(unit(2347), [phone({ car: '' })], now).yield).toBe(false);
    expect(shouldYield(unit(2347), [phone({ at: now - FRESH_MS - 1 })], now).yield).toBe(false);
  });
  it('another car unit is not a phone', () => {
    expect(shouldYield(unit(2347), [{ ...phone(), unit: true }], now).yield).toBe(false);
  });
  it('a phone never yields', () => {
    expect(shouldYield(phone(), [unit(2347)], now).yield).toBe(false);
  });
});

describe('car-seat noteSeat', () => {
  beforeEach(() => _resetSeats());
  it('pairs the reports of one person, not of two', () => {
    noteSeat(1, 'pixel', { car: 'Joying', listening: '1', name: 'Pixel' }, now);
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now + 1000).yield).toBe(true);
    expect(noteSeat(2, 'car2', { unit: '1', speech_ratio: '2347' }, now + 1000).yield).toBe(false);
  });
  it('takes back over when the phone mutes', () => {
    noteSeat(1, 'pixel', { car: 'Joying', listening: '1' }, now);
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now).yield).toBe(true);
    noteSeat(1, 'pixel', { car: 'Joying', listening: '0' }, now + 5000);
    expect(noteSeat(1, 'car', { unit: '1', speech_ratio: '2347' }, now + 5000).yield).toBe(false);
  });
});

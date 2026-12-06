import { describe, it, expect } from 'vitest';
import { homeOf, placeName, kmBetween } from '../intuition/place.js';

// Made-up coordinates (open sea), not anyone's home.
const HOME = { lat: 10.0, lng: 20.0 };
describe('place names (board 1259)', () => {
  it('home is the most seen fixed Wi-Fi place', () => {
    const map = {
      a: { lat: 10.0, lng: 20.0, address: 'x', n: 9 },
      b: { lat: 10.5, lng: 20.5, address: 'y', n: 4 },
      c: { lat: 11.0, lng: 21.0, address: 'z', n: 30, moves: true },
      d: { lat: 12.0, lng: 22.0, address: 'w', n: 2 },
    };
    expect(homeOf(map)).toEqual({ lat: 10.0, lng: 20.0, n: 9 });
    expect(homeOf({})).toBe(null);
    expect(homeOf({ d: map.d })).toBe(null);
  });
  it('names the place, never a street', () => {
    expect(placeName({ lat: 10.001, lng: 20.001 }, HOME)).toBe('home');
    expect(placeName({ lat: 10.02, lng: 20.0 }, HOME)).toBe('away, 2.2 km from home');
    expect(placeName({ lat: 10.5, lng: 20.0 }, HOME)).toBe('away, 56 km from home');
    expect(placeName({ lat: 10.0, lng: 20.0 }, null)).toBe(null);
    expect(placeName(null, HOME)).toBe(null);
  });
  it('measures in km', () => {
    expect(Math.round(kmBetween({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }))).toBe(111);
  });
});

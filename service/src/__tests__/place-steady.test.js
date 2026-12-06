import { describe, it, expect, beforeEach } from 'vitest';
import { placeOwnLine, _resetSaidPlace } from '../intuition/place.js';

// Made-up places, not his.
const fix = (lat, lng, address, speed = 0) => ({ lat, lng, address, speed, age_s: 5 });
const T = 1_800_000_000_000;

describe('the place line holds its words near the fix they came from (board 1272)', () => {
  beforeEach(() => _resetSaidPlace());
  it('driving: the next street and another spelling keep the first line', () => {
    const a = placeOwnLine(fix(40.0, 23.0, 'Main Road, Northshire, GR', 15), T);
    expect(a).toBe('Where he is now: Main Road, Northshire, GR.');
    expect(placeOwnLine(fix(40.01, 23.01, 'Side Street, Northshire, GR', 15), T + 30_000)).toBe(a);
    expect(placeOwnLine(fix(40.02, 23.02, 'Nortshire, GR', 15), T + 60_000)).toBe(a);
  });
  it('driving past 5 km, or after 10 minutes, the line is new', () => {
    const a = placeOwnLine(fix(40.0, 23.0, 'Main Road, Northshire, GR', 15), T);
    const b = placeOwnLine(fix(40.06, 23.0, 'Hill Road, Eastvale, GR', 15), T + 60_000);
    expect(b).not.toBe(a);
    expect(placeOwnLine(fix(40.061, 23.0, 'Other Road, Eastvale, GR', 15), T + 60_000 + 11 * 60_000)).toBe('Where he is now: Other Road, Eastvale, GR.');
  });
  it('standing still, a move of more than 300 m is a new line', () => {
    const a = placeOwnLine(fix(40.0, 23.0, 'Main Road, Northshire, GR'), T);
    expect(placeOwnLine(fix(40.001, 23.0, 'Main Rd, Northshire, GR'), T + 30_000)).toBe(a);
    expect(placeOwnLine(fix(40.01, 23.0, 'Mill Lane, Northshire, GR'), T + 60_000)).toBe('Where he is now: Mill Lane, Northshire, GR.');
  });
});

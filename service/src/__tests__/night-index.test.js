import { describe, it, expect } from 'vitest';
import { shouldBuild, nyHour, QUIET_MS } from '../night-index.js';

describe('night-index shouldBuild (board 1350)', () => {
  const quiet = QUIET_MS + 1;
  it('builds a missing index at 3 AM New York when nobody has talked for 20 min', () => {
    expect(shouldBuild({ missing: ['idx'], hour: 3, lastTurnAgoMs: quiet })).toBe(true);
  });
  it('never in the day, never right after a turn, never when off, running or nothing is missing', () => {
    expect(shouldBuild({ missing: ['idx'], hour: 14, lastTurnAgoMs: quiet })).toBe(false);
    expect(shouldBuild({ missing: ['idx'], hour: 5, lastTurnAgoMs: quiet })).toBe(false);
    expect(shouldBuild({ missing: ['idx'], hour: 3, lastTurnAgoMs: 60_000 })).toBe(false);
    expect(shouldBuild({ missing: ['idx'], hour: 3, lastTurnAgoMs: quiet, off: true })).toBe(false);
    expect(shouldBuild({ missing: ['idx'], hour: 3, lastTurnAgoMs: quiet, running: true })).toBe(false);
    expect(shouldBuild({ missing: [], hour: 3, lastTurnAgoMs: quiet })).toBe(false);
  });
  it('reads the hour in New York', () => {
    expect(nyHour(new Date('2026-12-11T08:30:00Z'))).toBe(3);
    expect(nyHour(new Date('2026-07-11T07:30:00Z'))).toBe(3);
  });
});

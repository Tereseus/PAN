import { describe, it, expect, beforeEach } from 'vitest';
import { holding, start, keep, count, release, isWait, HOLD_IDLE_MS } from '../floor-hold.js';

const DEV = 'phone-test';

describe('floor-hold', () => {
  beforeEach(() => release(DEV));

  it('reads the wait tag only when the reply is the tag', () => {
    expect(isWait('[WAIT]')).toBe(true);
    expect(isWait('  "[ wait ]')).toBe(true);
    expect(isWait('[AMBIENT]')).toBe(false);
    expect(isWait('[WA')).toBe(null);
    expect(isWait('Sure, take your time.')).toBe(false);
    expect(isWait('')).toBe(null);
  });

  it('keeps every line in order once it holds', () => {
    start(DEV, 'let me finish my thought first', 0);
    expect(holding(DEV, 10)).toBe(true);
    expect(keep(DEV, 'the first part is about energy', 20)).toBe('let me finish my thought first the first part is about energy');
    expect(count(DEV, 30)).toBe(2);
  });

  it('a line the phone joined onto the last kept one replaces it', () => {
    start(DEV, 'first part', 0);
    keep(DEV, 'second part', 10);
    expect(keep(DEV, 'second part and more of it', 20)).toBe('first part second part and more of it');
    expect(count(DEV, 30)).toBe(2);
  });

  it('drops a hold nobody ended', () => {
    start(DEV, 'wait for me', 0);
    expect(holding(DEV, HOLD_IDLE_MS + 1)).toBe(false);
  });

  it('release ends it', () => {
    start(DEV, 'wait for me', 0);
    release(DEV);
    expect(holding(DEV, 1)).toBe(false);
  });
});

describe('the newest held line for the HOLD rule (board 1252)', async () => {
  const { holdNewest } = await import('../floor-hold.js');
  it('names the newest line and how the phone heard it end', () => {
    expect(holdNewest('do you think it works?', 3, false)).toBe('His newest line, the last of those: "do you think it works?" His phone heard it end, not break off.');
    expect(holdNewest('and then the', 2, true)).toMatch(/break off mid-sentence/);
    expect(holdNewest('typed line', 2)).toBe('His newest line, the last of those: "typed line"');
  });
  it('says nothing extra when the newest line is the only one', () => {
    expect(holdNewest('only line', 1, false)).toBe('');
    expect(holdNewest('only line', 1, true)).toMatch(/break off/);
  });
});

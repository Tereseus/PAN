import { describe, it, expect } from 'vitest';
import { wentCold, coldText, COLD_MS } from '../cold-alert.js';

describe('cold-alert', () => {
  it('a normal warm step is not cold', () => {
    expect(wentCold(120)).toBe(false);
    expect(wentCold(COLD_MS - 1)).toBe(false);
  });
  it('a step of seconds is cold', () => {
    expect(wentCold(COLD_MS)).toBe(true);
    expect(wentCold(41_942)).toBe(true);
  });
  it('nothing measured is not cold', () => {
    expect(wentCold(NaN)).toBe(false);
    expect(wentCold(undefined)).toBe(false);
  });
  it('names the time, free memory and who holds the most', () => {
    const t = coldText('hub model server (Gemma)', 41_942, 3.2, 28.9, [{ name: 'llama-server', mb: 4687 }, { name: 'python', mb: 4367 }]);
    expect(t.title).toContain('41.9 s');
    expect(t.detail).toContain('3.2 of 28.9 GB');
    expect(t.detail).toContain('llama-server 4.6 GB');
    expect(t.detail).toContain('python 4.3 GB');
  });
});

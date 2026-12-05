import { describe, it, expect } from 'vitest';
import { validName, fitLine } from '../model-pull.js';

describe('adding a model to the hub (board 1238)', () => {
  it('takes only names the way Ollama writes them', () => {
    for (const ok of ['gemma4:e2b', 'qwen3:8b', 'llama3.3', 'hf.co/user/model:Q4_K_M'.replace('hf.co/', ''), 'library/qwen3:30b-a3b']) expect(validName(ok)).toBe(true);
    for (const bad of ['', 'rm -rf /', 'a b', 'x;y', '../etc', 'qwen3:8b && calc', ':tag']) expect(validName(bad)).toBe(false);
  });
  it('says whether it fits', () => {
    expect(fitLine(5e9, { freeDisk: 100e9, totalMem: 32e9 })).toEqual({ fits: true, line: '5.0 GB.' });
    expect(fitLine(50e9, { freeDisk: 20e9, totalMem: 32e9 }).fits).toBe(false);
    const big = fitLine(25e9, { freeDisk: 500e9, totalMem: 32e9 });
    expect(big.fits).toBe(true);
    expect(big.line).toMatch(/graphics card/);
  });
});

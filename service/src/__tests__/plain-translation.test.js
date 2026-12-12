// Report 208 (Dec 11): a bare translation from the cloud model is spoken, not dropped.
import { describe, it, expect } from 'vitest';
import { plainTranslation } from '../router.js';

describe('plainTranslation (report 208)', () => {
  it('keeps a bare translation', () => {
    expect(plainTranslation('你好嗎？')).toBe('你好嗎？');
    expect(plainTranslation('  How are you?  ')).toBe('How are you?');
    expect(plainTranslation('```\n點呀？\n```')).toBe('點呀？');
  });
  it('leaves JSON, placeholders and nothing alone', () => {
    expect(plainTranslation('{"intent":"translate","response":"x"}')).toBe('');
    expect(plainTranslation('[ambient]')).toBe('');
    expect(plainTranslation('   ')).toBe('');
  });
});

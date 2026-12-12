import { describe, it, expect } from 'vitest';
import { wordsOf, pickRecall, recallBlock } from '../person-memory.js';

describe('person memory (board 1084)', () => {
  const rows = [
    { id: 4, at: '2026-12-09 10:00', said: 'what time is it', reply: 'Ten.' },
    { id: 3, at: '2026-12-08 10:00', said: 'my violin lesson moved to Thursday', reply: 'Thursday it is.' },
    { id: 2, at: '2026-12-07 10:00', said: 'I like the blue bicycle', reply: '' },
    { id: 1, at: '2026-12-01 10:00', said: 'the violin teacher is called Mira', reply: 'Mira, got it.' },
  ];
  it('searches by the words that carry meaning', () => {
    expect(wordsOf('When is my violin lesson?')).toEqual(['violin', 'lesson']);
  });
  it('gives back older lines that share words, most shared first', () => {
    const got = pickRecall(rows, 'when is the violin lesson');
    expect(got.map((r) => r.id)).toEqual([3, 1]);
  });
  it('gives nothing for a line with no searchable words, and skips the newest when told', () => {
    expect(pickRecall(rows, 'is it ok')).toEqual([]);
    expect(pickRecall(rows, 'violin', { skipNewest: 2 }).map((r) => r.id)).toEqual([1]);
  });
  it('the block names the person and keeps their words', () => {
    const b = recallBlock([rows[3]], 'Maria');
    expect(b).toMatch(/^What Maria said to you before/);
    expect(b).toContain('Maria: the violin teacher is called Mira | You: Mira, got it.');
    expect(recallBlock([], 'Maria')).toBe('');
  });
});

import { describe, it, expect } from 'vitest';
import { talkLines } from '../recent-talk.js';
import { oneOffPhrase } from '../router.js';

const row = (role, text, at) => ({ data: JSON.stringify({ role, text }), created_at: `2026-12-12 ${at}:00` });

describe('recent talk for the smart model', () => {
  it('keeps every line, his and ΠAN, interpreted ones too, oldest first', () => {
    const s = talkLines([row('user', 'Καλημέρα, τι κάνεις;', '00:40'), row('assistant', 'Good morning, how are you?', '00:40'), row('user', 'stop translating', '01:02')]);
    expect(s.split('\n')).toEqual(['[00:40] He: Καλημέρα, τι κάνεις;', '[00:40] ΠAN: Good morning, how are you?', '[01:02] He: stop translating']);
  });
  it('keeps the newest when too long, skips broken rows', () => {
    const rows = [{ data: 'x' }, ...Array.from({ length: 50 }, (_, i) => row('user', `line ${i} ${'w'.repeat(40)}`, '01:00'))];
    const s = talkLines(rows, { maxChars: 600 });
    expect(s.length).toBeLessThanOrEqual(600);
    expect(s.endsWith(`line 49 ${'w'.repeat(40)}`)).toBe(true);
  });
});

describe('a one-off translation names its phrase', () => {
  it('finds the phrase, and none in a line only about translating', () => {
    expect(oneOffPhrase('how do you say good night in Greek')).toBe('good night');
    expect(oneOffPhrase('translate "where is the bus" into Greek')).toBe('where is the bus');
    expect(oneOffPhrase('look at everything said when I was speaking Greek and you were translating them in English')).toBe('');
  });
});

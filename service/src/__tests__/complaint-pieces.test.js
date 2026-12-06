// Reading a long line for a complaint by its parts (his-reports.js complaintPieces, Dec 6).
// Made-up lines only.
import { describe, it, expect } from 'vitest';
import { complaintPieces, complaintOverPieces, PIECE_MAX } from '../his-reports.js';

const S = (cls, s, other) => [{ cls, s }, { cls: 'other', s: other }];

describe('complaintPieces', () => {
  it('a short line is read whole', () => {
    expect(complaintPieces('that answer was wrong')).toEqual(['that answer was wrong']);
  });
  it('a long line with stops is read by its sentences of 4 words or more', () => {
    const t = 'The drive was lovely today and the weather held up the whole way to the coast, which was a nice surprise for everybody in the car. ' +
      'You answered quickly and it felt like a real talk the whole time we were on the road. ' +
      'The map is fine. Okay. ' +
      'The thing that should switch on by itself when I plug the cable in still does not work at all and I had to do it by hand again.';
    expect(t.length).toBeGreaterThan(PIECE_MAX);
    const p = complaintPieces(t);
    expect(p).toContain('The thing that should switch on by itself when I plug the cable in still does not work at all and I had to do it by hand again.');
    expect(p).not.toContain('Okay.');
    expect(p.every((x) => x.length <= PIECE_MAX)).toBe(true);
  });
  it('a long run with no stops is read in overlapping windows of 30 words', () => {
    const words = Array.from({ length: 70 }, (_, i) => `w${i}`).join(' ') + ' and the lines keep showing up in the chat when nothing was said';
    const p = complaintPieces(words);
    expect(p.length).toBeGreaterThan(2);
    expect(p.every((x) => x.split(' ').length <= 30)).toBe(true);
    expect(p.some((x) => x.endsWith('when nothing was said'))).toBe(true);
  });
  it('at most 8 parts', () => {
    const t = Array.from({ length: 20 }, (_, i) => `This is sentence number ${i} of a very long talk about trees and forests.`).join(' ');
    expect(complaintPieces(t).length).toBe(8);
  });
});

describe('complaintOverPieces', () => {
  it('one part that is a complaint is enough; the surest kind wins', () => {
    expect(complaintOverPieces([S('other', 0.7, 0.7), S('broken', 0.66, 0.58), S('slow', 0.7, 0.6)])).toBe('slow');
  });
  it('no part over the bar files nothing', () => {
    expect(complaintOverPieces([S('broken', 0.6, 0.58), S('other', 0.8, 0.8)])).toBe(null);
    expect(complaintOverPieces([])).toBe(null);
  });
});

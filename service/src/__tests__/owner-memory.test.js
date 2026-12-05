import { describe, it, expect } from 'vitest';
import { parseMemoryFile, indexText, closestFiles } from '../owner-memory.js';
import { assembleContext } from '../smart-context.js';

describe('owner-memory', () => {
  it('reads a memory file front matter and body', () => {
    const p = parseMemoryFile('---\nname: sam-bike\ndescription: "Sam\'s bike shop opens in May"\nmetadata:\n  type: project\n---\n\nThe shop is in the old bakery.\n');
    expect(p.name).toBe('sam-bike');
    expect(p.description).toBe("Sam's bike shop opens in May");
    expect(p.body).toBe('The shop is in the old bakery.');
    expect(parseMemoryFile('no front matter').body).toBe('no front matter');
  });

  it('turns the index links into their words and clips it', () => {
    expect(indexText('- [Bike shop](project_bike.md) — opens in May · [[sam-bike]]')).toBe('- Bike shop — opens in May · sam-bike');
    expect(indexText('x'.repeat(50), 10).length).toBe(10);
  });

  it('picks the closest files, best first', () => {
    const files = [{ name: 'a', v: [1, 0] }, { name: 'b', v: [0, 1] }, { name: 'c', v: [0.7, 0.7] }, { name: 'd', v: null }];
    const cos = (x, y) => (x[0] * y[0] + x[1] * y[1]) / (Math.hypot(...x) * Math.hypot(...y));
    expect(closestFiles([1, 0.1], files, 2, cos).map((x) => x.f.name)).toEqual(['a', 'c']);
    expect(closestFiles(null, files, 2, cos)).toEqual([]);
  });

  it('goes to the smart model only at level off', () => {
    const memory = 'His memory index: G16 laptop, Mint desktop';
    expect(assembleContext({ memory, level: 'off' })).toContain('G16 laptop');
    for (const level of ['full', 'names']) expect(assembleContext({ memory, sheet: 'Topic: a bike', level }).includes('G16')).toBe(false);
  });
});

import { memoryTurn } from '../smart-context.js';
describe('memoryTurn', () => {
  it('is his turn unless a person or another voice', () => {
    expect(memoryTurn({})).toBe(true);
    expect(memoryTurn({ voice_his: true })).toBe(true);
    expect(memoryTurn({ voice_his: false })).toBe(false);
    expect(memoryTurn({ wearer: false })).toBe(false);
    expect(memoryTurn({ person: { id: 3 } })).toBe(false);
  });
});

import { linksIn, linkKey, linkedFiles } from '../owner-memory.js';
describe('linked notes (board 1229)', () => {
  it('reads [[links]] once each, as keys', () => {
    expect(linksIn('see [[project_bike]] and [[Sam-Bike|the shop]], again [[project_bike]]')).toEqual(['project_bike', 'sam_bike']);
    expect(linkKey('project-bike.md')).toBe('project_bike');
  });

  it('pulls the notes the picked notes link to, by file, short file or name, closest first, never twice', () => {
    const a = { file: 'project_bike.md', name: 'sam-bike', body: 'Links [[reference_bank]] [[van]] [[missing]] [[sam-bike]]', v: [1, 0] };
    const bank = { file: 'reference_bank.md', name: 'bank', body: '', v: [0, 1] };
    const van = { file: 'project_van.md', name: 'the-van', body: '', v: [0.9, 0.1] };
    const other = { file: 'user_x.md', name: 'x', body: '', v: [1, 0] };
    const near = [{ f: a, s: 1 }];
    const got = linkedFiles([1, 0], near, [a, bank, van, other]);
    expect(got.map(({ f }) => f.name)).toEqual(['the-van', 'bank']);
    expect(linkedFiles([1, 0], near, [a, bank, van], 1).map(({ f }) => f.name)).toEqual(['the-van']);
    expect(linkedFiles([1, 0], [], [a, bank])).toEqual([]);
  });
});

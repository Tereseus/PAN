// Show me how (board 1365): the guide split into sections and found by meaning; the spots match the app's.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { sectionsOf, guideFind, SPOTS, GUIDE_DIR, _resetGuide } from '../show-me-how.js';

describe('show me how (board 1365)', () => {
  it('splits a guide page into its sections', () => {
    const s = sectionsOf('people', readFileSync(`${GUIDE_DIR}/people.html`, 'utf8'));
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(s.some((x) => /Adding someone/.test(x.title))).toBe(true);
    for (const x of s) expect(x.text).not.toMatch(/<[a-z]/i);
  });

  it('finds the closest section by meaning, best first', async () => {
    _resetGuide();
    // A made-up embedder: the direction is whether a text is about adding people.
    const dir = (t) => (/add|person|someone/i.test(t) ? [1, 0.1] : [0.1, 1]);
    const r = await guideFind('how do I put my brother in', {
      embed: async (texts) => texts.map(dir), vecOf: async () => [1, 0], top: 3,
      cosine: (a, b) => (a[0] * b[0] + a[1] * b[1]) / Math.hypot(...a) / Math.hypot(...b),
    });
    expect(r.sections.length).toBe(3);
    expect(r.sections[0].score).toBeGreaterThan(0.9);
    expect(r.sections[0].score).toBeGreaterThanOrEqual(r.sections[2].score);
  });

  it('without the embedder it gives the page names', async () => {
    _resetGuide();
    const r = await guideFind('anything', { embed: async () => null });
    expect(r.sections).toEqual([]);
    expect(r.pages).toContain('People and groups');
  });

  it('the hub\'s spots are the app\'s spots', () => {
    const kt = readFileSync(new URL('../../../android/app/src/main/java/dev/pan/app/ui/components/Pointer.kt', import.meta.url), 'utf8');
    const app = [...kt.matchAll(/Spot\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(Object.keys(SPOTS).sort()).toEqual(app);
  });
});

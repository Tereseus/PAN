// The model upgrade ladder (board 1369): a try of a fix is logged with its model; a report alike a
// recent try marks it still broken and the retry names the next model up.
import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let L;
beforeAll(async () => {
  process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-ladder-'));
  L = await import('../model-ladder.js');
});

// Made-up meaning vectors: the words decide the direction.
const VEC = { tether: [1, 0, 0], tetherAgain: [0.95, 0.1, 0], music: [0, 1, 0] };
const cosine = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };
const vecOf = async (t) => (/tether|plug/i.test(t) ? (/again|still/i.test(t) ? VEC.tetherAgain : VEC.tether) : VEC.music);

describe('model ladder (board 1369)', () => {
  it('rungs: default sonnet then opus; the top one repeats', () => {
    expect(L.rungsFor('pan', '')).toEqual(['sonnet', 'opus']);
    expect(L.nextRung(0, ['sonnet', 'opus'])).toBe(1);
    expect(L.nextRung(1, ['sonnet', 'opus'])).toBe(1);
    expect(L.rungsFor('woe', '{"woe":["haiku","sonnet","opus"]}')).toEqual(['haiku', 'sonnet', 'opus']);
  });

  it('a new try starts one up after a still broken, back at the bottom after fixed', () => {
    const rungs = ['sonnet', 'opus'];
    expect(L.startRung([], rungs)).toBe(0);
    expect(L.startRung([{ at: 1, rung: 0, outcome: 'still_broken' }], rungs)).toBe(1);
    expect(L.startRung([{ at: 1, rung: 0, outcome: 'still_broken' }, { at: 2, rung: 1, outcome: 'fixed' }], rungs)).toBe(0);
  });

  it('a report alike a recent try marks it still broken and names the next model', async () => {
    const now = Date.now();
    const a = L.recordAttempt({ task: 'USB tethering remembers the car', model: 'sonnet', summary: 'waits for the car Bluetooth before asking', now: now - 3600_000 });
    expect(a).toMatchObject({ ok: true, rung: 0, model: 'sonnet' });
    L.recordAttempt({ task: 'Music app picks Spotify', model: 'sonnet', now: now - 3000_000 });
    const lines = await L.laddersFor([{ id: 7, his_words: 'it still asks again every time I plug into the car', first_at: now }], { vecOf, cosine, now });
    expect(lines.get(7)).toMatch(/still failing/);
    expect(lines.get(7)).toMatch(/goes to opus/);
    const log = L.ladderLog({ project: 'pan' });
    expect(log.find((r) => r.id === a.id)).toMatchObject({ outcome: 'still_broken', report_id: 7 });
    expect(log.find((r) => r.task === 'Music app picks Spotify').outcome).toBe('tried');
    // the retry is logged on the next rung by itself
    expect(L.recordAttempt({ task: 'USB tethering remembers the car', model: 'opus', now })).toMatchObject({ rung: 1 });
  });

  it('a report unlike any try is a first try on the bottom rung', async () => {
    const lines = await L.laddersFor([{ id: 8, his_words: 'what song is this', first_at: Date.now() }], { vecOf: async (t) => (t === 'what song is this' ? [0, 0, 1] : vecOf(t)), cosine });
    expect(lines.get(8)).toMatch(/a first try, on sonnet/);
  });
});

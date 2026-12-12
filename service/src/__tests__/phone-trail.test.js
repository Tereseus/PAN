// Board 1395: what he does on his phone, kept and told to the models as a few lines.
import { describe, it, expect } from 'vitest';
import { cleanEntry, trailLines } from '../phone-trail.js';

const now = 2_000_000_000_000;
describe('phone trail', () => {
  it('keeps only real entries', () => {
    expect(cleanEntry({ at: now - 1000, pkg: 'com.chat', app: 'Chat', kind: 'tap', label: 'Send' }, now)).toMatchObject({ app: 'Chat', kind: 'tap', label: 'Send', by_pan: 0 });
    expect(cleanEntry({ at: now, pkg: 'com.chat', kind: 'scrolled' }, now)).toBeNull();
    expect(cleanEntry({ at: now, kind: 'tap' }, now)).toBeNull();
    expect(cleanEntry({ at: now + 3_600_000, pkg: 'a', kind: 'tap' }, now)).toBeNull();
    expect(cleanEntry({ at: now, pkg: 'a', kind: 'tap', by: 'pan' }, now).by_pan).toBe(1);
  });
  it('says his doings, not ΠAN’s, newest last', () => {
    const rows = [
      { at: now - 120_000, app: 'Chat', kind: 'screen', label: 'Chat', by_pan: 0 },
      { at: now - 60_000, app: 'Chat', kind: 'typed', label: 'see you at six', by_pan: 0 },
      { at: now - 30_000, app: 'Chat', kind: 'tap', label: 'Send', by_pan: 0 },
      { at: now - 10_000, app: 'Maps', kind: 'screen', label: '', by_pan: 1 },
    ];
    const s = trailLines(rows, { now });
    expect(s.split('\n')).toHaveLength(3);
    expect(s).toContain('typed "see you at six" in Chat');
    expect(s).toContain('30 s ago: tapped "Send" in Chat');
    expect(s).not.toContain('Maps');
    expect(trailLines([], { now })).toBe('');
  });
});

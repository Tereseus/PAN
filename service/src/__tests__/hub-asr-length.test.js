// How long a line the hub hears again itself (hub-asr.js hearable). Dec 6 in the car his lines ran
// 25 to 30 s; past the old 30 s cap the car's own garbled words were used instead.
import { describe, it, expect } from 'vitest';
import { hearable, MAX_HEAR_S } from '../hub-asr.js';
import { audioStreams } from '../audio-stream.js';

const SR = 16000;

describe('hub hearing length', () => {
  it('hears a 30 to 60 s line, not a click or an hour', () => {
    expect(MAX_HEAR_S).toBeGreaterThanOrEqual(60);
    expect(hearable(Math.round(SR * 30.7))).toBe(true);   // the 14:00:15 car line
    expect(hearable(SR * 55)).toBe(true);
    expect(hearable(SR * 0.2)).toBe(false);
    expect(hearable(SR * 61)).toBe(false);
  });
  it('a 40 s streamed line is kept whole for the turn', () => {
    const s = audioStreams({ transcribe: async () => null, shouldTranscribe: () => false, log: () => {} });
    const piece = Buffer.alloc(SR * 2);   // 1 s of PCM16
    let ok = true;
    for (let i = 0; i < 40; i++) ok = s.addChunk({ device: 'car', id: 'line1', seq: i, pcm: piece, tail: false }).ok && ok;
    expect(ok).toBe(true);
  });
});

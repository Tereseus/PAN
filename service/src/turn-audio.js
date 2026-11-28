// The sound of every real voice turn, kept on the hub for good, so his own bench and training can
// use his real voice in his real rooms and car (the owner, Nov 28: "keep all of them so we can
// train on them"). Nothing here deletes a file.
//
// One WAV per turn (16 kHz mono 16 bit, as the device sends it) under
// <data>/turn-audio/<YYYY-MM-DD>/<turn>.wav, and one JSON line per turn in
// <data>/turn-audio/index-<YYYY-MM>.jsonl with what the device and the hub heard. The reply and the
// timings join on the turn id (voice-timing.js). About 32 KB a second of speech: a busy day is
// tens of MB, a year a few GB.
//
// Never kept: bench turns, Don't remember turns, another person's device, the voice test device.
// The caller checks those (routes/api.js).
import { mkdirSync, writeFile, appendFile } from 'fs';
import { join } from 'path';
import { getDataDir } from './platform.js';

function wavHeader(bytes, rate = 16000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(bytes, 40);
  return h;
}

const pad = (n) => String(n).padStart(2, '0');

/** The folder and file a turn's sound goes to. */
export function turnAudioPaths(turnId, at = Date.now(), dir = getDataDir()) {
  const d = new Date(at);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const root = join(dir, 'turn-audio');
  const safeTurn = String(turnId || `t${at}`).replace(/[^\w-]/g, '');
  return {
    folder: join(root, day),
    wav: join(root, day, `${safeTurn}.wav`),
    index: join(root, `index-${d.getFullYear()}-${pad(d.getMonth() + 1)}.jsonl`),
    rel: `${day}/${safeTurn}.wav`,
  };
}

/**
 * Keeps one turn's sound. audio is base64 PCM16 at 16 kHz. Never throws, never waits on the disk:
 * the turn goes on while the file is written.
 */
export function keepTurnAudio({ turnId, audio, device, phoneText, hubText, likeness, verdict, at = Date.now(), dir } = {}) {
  try {
    if (!audio) return null;
    const pcm = Buffer.from(String(audio), 'base64');
    if (pcm.length < 3200) return null;   // under 0.1 s: nothing said
    const p = turnAudioPaths(turnId, at, dir);
    mkdirSync(p.folder, { recursive: true });
    writeFile(p.wav, Buffer.concat([wavHeader(pcm.length), pcm]), (e) => { if (e) console.warn('[turn-audio] write failed:', e.message); });
    const row = {
      at, turn: turnId, device: device || null, file: p.rel, ms: Math.round(pcm.length / 32),
      phone: phoneText ? String(phoneText).slice(0, 2000) : null,
      hub: hubText ? String(hubText).slice(0, 2000) : null,
      likeness: typeof likeness === 'number' ? Math.round(likeness * 100) / 100 : null,
      his: verdict === undefined ? null : verdict,
    };
    appendFile(p.index, JSON.stringify(row) + '\n', (e) => { if (e) console.warn('[turn-audio] index failed:', e.message); });
    return p;
  } catch (e) {
    console.warn('[turn-audio] skipped:', e.message);
    return null;
  }
}

// The sound of a turn that comes up while he is still talking (board 1193, app 0.5.81+).
//
// Before this, the phone sent the whole line's sound with the turn after he stopped
// (/query/stream audio_ulaw). On mobile data that upload took 0.3 to 4.2 s (Dec 1), the biggest
// single wait in a turn, while the hub needed only about 0.26 s to hear the line. Now the phone
// sends the sound in pieces of about a quarter second while he talks
// (POST /api/v1/voice/audio-chunk), and the turn only names the stream (audio_stream_id).
//
// Kept here, apart from the route, so a test holds the rules (__tests__/audio-stream.test.js):
// - Pieces are put in order by their number; the stream is whole up to the first missing one.
// - The hub starts hearing the line as soon as the phone says it has likely ended (a piece marked
//   tail, sent when the phone's VAD first hears silence after speech) or when pieces stop coming
//   for idleMs. When the turn arrives the words are usually ready, and the turn waits on that same
//   hearing, never a second one.
// - Sound after a hearing started makes that hearing stale: the next tail starts a new one.
// - Long talk (board 1336, car Dec 8: one 16 s stretch heard about a dozen times from its start, up to
//   1.8 s of hearing each, on the CPU the models share): one early hearing at a time per stream; a
//   pause during it waits and hears the newest sound once it ends. A pause on the idle timer alone
//   (no tail from the phone) starts another early hearing only after minNewBytes of new sound.
// - Memory only, nothing written to disk: a stream goes 60 s after its last piece, one stream can
//   hold at most maxStreamBytes, and all of them together at most maxTotalBytes (oldest go first).
// - A turn that finds its stream gone or missing pieces gets an error, and the phone sends the
//   sound with the turn as before.

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SEQ = 4096;

/** G.711 mu-law to 16-bit PCM little endian (the phone's util/Ulaw.kt the other way). */
export function ulawToPcm16(u) {
  const pcm = Buffer.alloc(u.length * 2);
  for (let i = 0; i < u.length; i++) {
    const v = ~u[i] & 0xff, exp = (v >> 4) & 7, x = ((((v & 0x0f) << 3) + 0x84) << exp) - 0x84;
    pcm.writeInt16LE(v & 0x80 ? -x : x, i * 2);
  }
  return pcm;
}

/**
 * transcribe(pcm Buffer, stream) -> Promise<text|null>: the hub's hearing of a line.
 * shouldTranscribe(device) -> bool: false skips the early hearing (the turn still hears it).
 */
export function audioStreams({
  transcribe,
  shouldTranscribe = () => true,
  maxAgeMs = 60_000,
  maxStreamBytes = 64 * 32_000,       // 64 s of 16 kHz PCM16 (40 s until Dec 6; the hub hears up to 60 s)
  maxTotalBytes = 16 * 1024 * 1024,
  idleMs = 300,
  minNewBytes = 32_000,               // 1 s of 16 kHz PCM16
  now = () => Date.now(),
  timers = { set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clear: (t) => clearTimeout(t) },
  log = () => {},
} = {}) {
  const streams = new Map();   // `${device}|${id}` -> stream
  let total = 0;

  const keyOf = (device, id) => `${device}|${id}`;

  function remove(s, why) {
    if (!streams.has(s.key)) return;
    streams.delete(s.key);
    total -= s.bytes;
    if (s.idle) timers.clear(s.idle);
    s.idle = null;
    s.gone = why;
    for (const w of s.waiters.splice(0)) w();
    if (why !== 'taken') log(`stream ${s.id} from ${s.device} dropped (${why})`);
  }

  function sweep() {
    const t = now();
    for (const s of [...streams.values()]) if (t - s.lastAt > maxAgeMs) remove(s, 'expired');
  }

  const pcmOf = (s, count) => {
    const parts = [];
    for (let i = 0; i < count; i++) parts.push(s.chunks.get(i));
    return Buffer.concat(parts);
  };

  // One hearing per state of the stream. The same promise serves the turn later.
  function hear(s, count) {
    if (s.asr && s.asr.count === count) return s.asr.promise;
    const pcm = pcmOf(s, count);
    const promise = Promise.resolve().then(() => transcribe(pcm, s)).catch(() => null);
    s.asr = { count, promise, early: false };
    return promise;
  }

  // Everything the phone has sent so far is here, in order.
  const whole = (s) => s.have > 0 && s.have === s.maxSeq + 1;

  function startEarly(s, why) {
    if (!whole(s) || (s.asr && s.asr.count === s.have)) return;
    if (!shouldTranscribe(s.device)) return;
    // One early hearing at a time: the pause waits for it, then hears the newest sound.
    if (s.earlyBusy) { s.earlyAgain = s.earlyAgain === 'tail' ? 'tail' : why; return; }
    if (why === 'pieces stopped' && s.earlyBytes && s.bytes - s.earlyBytes < minNewBytes) return;
    const promise = hear(s, s.have);
    s.asr.early = true;
    s.earlyBusy = true;
    s.earlyBytes = s.bytes;
    log(`stream ${s.id}: hearing ${s.have} pieces early (${why})`);
    promise.finally(() => {
      s.earlyBusy = false;
      const again = s.earlyAgain;
      s.earlyAgain = null;
      if (again && streams.get(s.key) === s) startEarly(s, again);
    });
  }

  /** A piece arrives. Returns { ok, have } or { ok: false, error }. */
  function addChunk({ device, id, seq, pcm, tail = false }) {
    sweep();
    if (!device || !ID_RE.test(String(id || ''))) return { ok: false, error: 'bad_id' };
    if (!Number.isInteger(seq) || seq < 0 || seq > MAX_SEQ) return { ok: false, error: 'bad_seq' };
    if (!Buffer.isBuffer(pcm) || pcm.length % 2) return { ok: false, error: 'bad_sound' };
    const key = keyOf(device, id);
    let s = streams.get(key);
    if (!s) {
      s = { key, device, id, chunks: new Map(), have: 0, maxSeq: -1, tailSeq: -1, bytes: 0,
        createdAt: now(), lastAt: now(), asr: null, idle: null, waiters: [], over: false, gone: null,
        earlyBusy: false, earlyAgain: null, earlyBytes: 0 };
      streams.set(key, s);
    }
    s.lastAt = now();
    if (s.over) return { ok: false, error: 'too_big' };
    if (s.chunks.has(seq)) return { ok: true, have: s.have };   // sent twice
    if (s.bytes + pcm.length > maxStreamBytes) {
      // Too long for one turn: nothing of it is kept, and the turn sends its sound itself.
      total -= s.bytes;
      s.bytes = 0;
      s.chunks.clear();
      s.over = true;
      s.asr = null;
      log(`stream ${id} from ${device} over ${maxStreamBytes} bytes: dropped, the turn sends its own sound`);
      return { ok: false, error: 'too_big' };
    }
    s.chunks.set(seq, pcm);
    s.bytes += pcm.length;
    total += pcm.length;
    if (seq > s.maxSeq) s.maxSeq = seq;
    while (s.chunks.has(s.have)) s.have++;
    if (tail && seq > s.tailSeq) s.tailSeq = seq;
    // New sound after a hearing started: that hearing is not of the whole line any more.
    if (s.asr && seq >= s.asr.count) s.asr = null;
    // Over the cap for all streams: the oldest go first, this one last.
    if (total > maxTotalBytes) {
      const old = [...streams.values()].filter((x) => x !== s).sort((a, b) => a.lastAt - b.lastAt);
      for (const o of old) { if (total <= maxTotalBytes) break; remove(o, 'memory cap'); }
    }
    for (const w of s.waiters.splice(0)) w();
    if (s.tailSeq >= 0 && s.tailSeq === s.maxSeq) startEarly(s, 'tail');
    if (s.idle) timers.clear(s.idle);
    s.idle = timers.set(() => { s.idle = null; if (streams.get(key) === s) startEarly(s, 'pieces stopped'); }, idleMs);
    return { ok: true, have: s.have };
  }

  /** The phone dropped this stream (the sound did not become a turn). */
  function drop(device, id) {
    const s = streams.get(keyOf(device, id));
    if (s) remove(s, 'phone dropped it');
    return !!s;
  }

  /**
   * The turn names its stream and how many pieces it has. Waits up to waitMs for pieces still on
   * their way. Returns { pcm, hear(), early } (hear() is the one hearing of the line, started
   * early or now), or { error } and the phone sends the sound with the turn instead.
   */
  async function take({ device, id, count, waitMs = 800 }) {
    sweep();
    if (!device || !ID_RE.test(String(id || ''))) return { error: 'bad_id' };
    if (!Number.isInteger(count) || count <= 0 || count > MAX_SEQ + 1) return { error: 'bad_count' };
    const key = keyOf(device, id);
    const until = now() + waitMs;
    let s = streams.get(key);
    while (!s || (!s.over && s.have < count)) {
      const left = until - now();
      if (left <= 0) break;
      await new Promise((resolve) => {
        const t = timers.set(resolve, Math.min(left, 50));
        if (s) s.waiters.push(() => { timers.clear(t); resolve(); });
      });
      s = streams.get(key);
    }
    if (!s) return { error: 'unknown' };
    if (s.over) { remove(s, 'too big'); return { error: 'too_big' }; }
    if (s.have < count) return { error: 'missing', have: s.have };
    const pcm = pcmOf(s, count);
    const early = !!(s.asr && s.asr.count === count && s.asr.early);
    const promise = hear(s, count);
    remove(s, 'taken');
    return { pcm, early, hear: () => promise };
  }

  function stats() {
    return { streams: streams.size, bytes: total };
  }

  return { addChunk, drop, take, sweep, stats };
}

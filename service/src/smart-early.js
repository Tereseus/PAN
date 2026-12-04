// Start the smart model beside the voice model (board 1220, the owner Dec 4 2026: "If I can make my
// average be 2, that would be really good, or even less than 2, like 1.5").
//
// With "Send everything" on (smart_model_more 'all') the voice model reads every line first and
// hands most of them to his smart model ([THINK], or reader-alone.js). The smart model only started
// once the voice model had decided, so its wait came on top: on his phone Dec 3 and 4 the voice
// model took 0.5 to 2.5 s to hand over, and the first words came 3.1 to 6.2 s after he stopped.
//
// Now the smart model's request goes out when the voice model starts, with the same prompt the
// hand-off would send (smart-more.js smartMorePrompt, THINK). Its words are held. When the voice
// model hands the line over, the held words are said at once and the rest streams. When the voice
// model keeps the line (short talk, a timer, the camera), the early request is stopped and nothing
// of it is said.
//
// Only when the smart model's kept-open program is free (smart-ready.js): a fresh Claude program per
// line would load the hub's processor while the voice model reads. Lines of SHORT_WORDS words or
// fewer are left to the voice model, which keeps those (reader-alone.js readerMayAnswer).
// Setting smart_model_early: 'off' turns it off; anything else (empty included) is on.

import { get } from './db.js';
import { SHORT_WORDS, wordCount } from './reader-alone.js';

/** Whether the switch is on (on unless it is 'off'). */
export function smartEarlyOn() {
  try {
    const v = String(get("SELECT value FROM settings WHERE key = 'smart_model_early'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase();
    return v !== 'off';
  } catch { return true; }
}

/**
 * Whether to start the smart model early on this line. Pure.
 * all: 'Send everything'; alone: the voice model keeps only short talk; free: the kept-open program
 * can take a line now; quiet: ΠAN is told to keep Claude quiet; interpreting: a translation turn.
 */
export function startEarly({ on = true, all, alone, now, free, quiet = false, interpreting = false, text = '' }) {
  if (!on || !all || !alone || !now || !free || quiet || interpreting) return false;
  return wordCount(text) > SHORT_WORDS;
}

/**
 * Reads a stream ahead into a buffer from now on, so its request goes out at once.
 *   take()   the stream from its start: what is held, then the rest as it comes
 *   cancel() stops it (aborts the request through the given controller); nothing more is read
 *   held()   how many pieces have come so far
 * An error in the stream is thrown from take().
 */
export function readAhead(stream, controller = null) {
  const buf = [];
  let done = false, err = null, wake = null, stopped = false;
  const poke = () => { const w = wake; wake = null; if (w) w(); };
  (async () => {
    try { for await (const c of stream) { if (stopped) break; buf.push(c); poke(); } }
    catch (e) { if (!stopped) err = e; }
    finally { done = true; poke(); }
  })();
  return {
    held: () => buf.length,
    cancel() { if (stopped) return; stopped = true; try { controller?.abort(); } catch {} },
    async *take() {
      let i = 0;
      while (true) {
        if (i < buf.length) { yield buf[i++]; continue; }
        if (done) { if (err) throw err; return; }
        await new Promise((r) => { wake = r; });
      }
    },
  };
}

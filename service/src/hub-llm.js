// The hub's bigger model (voice_world_model, "ollama:<name>") on ΠAN's own llama-server, the way the
// voice reader runs (voice-reader.js, steward.js), for voice turns only.
//
// Why: Ollama reads the whole prompt again on every call for this model. Measured on the hub
// (Nov 28, pan-gemma-r4 and gemma4:e2b): the same 494 token prompt start, three calls in a row,
// 2.6 to 2.8 s each, nothing reused. The bigger model's fixed block alone is most of that, so
// every knowledge question waited about 3 s before the model had even reached his line. A
// llama-server with one slot and --swa-full keeps what a prompt shares with the last one, so a
// turn reads only what is new.
//
// On with setting hub_model_server = "on" (steward starts the server, llm.js routes voice turns to
// it). Off, or the server down, everything goes to Ollama as before.
import { get } from './db.js';
import { noteReads, readsFromTimings } from './voice-timing.js';
import { keepVoiceSlot } from './slot-keep.js';
import { turnOf } from './bench-context.js';
import { inLane } from './model-lane.js';

export const HUB_LLM_PORT = 7788;
// The background jobs' server on the same model (steward.js, board 1174).
export const HUB_BG_PORT = 7789;

let _cache = { at: 0, model: null };
/** The Ollama model name the hub model server serves, or null when it is off. */
export function hubLlmModel() {
  if (Date.now() - _cache.at < 30_000) return _cache.model;
  let model = null;
  try {
    const on = String(get("SELECT value FROM settings WHERE key = 'hub_model_server'")?.value || '').replace(/^"|"$/g, '').trim();
    const world = String(get("SELECT value FROM settings WHERE key = 'voice_world_model'")?.value || '').replace(/^"|"$/g, '').trim();
    if (on === 'on' && world.startsWith('ollama:')) model = world.slice('ollama:'.length);
  } catch {}
  _cache = { at: Date.now(), model };
  return model;
}

// His voice turns (VOICE_SLOT) go to :7788, every other caller of the same model (smart steward,
// consolidation, task reconcile...) to :7789 (BACKGROUND_SLOT). Before Nov 30 those went to Ollama,
// which kept a second copy of the model loaded for good while the hub was short of memory. On Nov 30
// they shared one server with two slots, which read every voice prompt 2.7 times slower (steward.js).
export const VOICE_SLOT = 0;
export const BACKGROUND_SLOT = 1;
const portFor = (slot) => (slot === BACKGROUND_SLOT ? HUB_BG_PORT : HUB_LLM_PORT);

// A server that refused a connection is not asked again for a minute: the call goes to Ollama.
// Each server on its own, so a background server that is down never sends a voice turn away.
const _downUntil = new Map();
export function hubLlmUsable(model, slot = VOICE_SLOT) {
  return !!model && hubLlmModel() === model && Date.now() > (_downUntil.get(portFor(slot)) || 0);
}
export function markHubLlmDown(slot = VOICE_SLOT) { _downUntil.set(portFor(slot), Date.now() + 60_000); }

// Background work waits while he talks (board 1179): in the car on Dec 1 a live turn's read fell to
// 25 tokens a second (13.2 s, an 18 s turn) while other work read on the same eight cores. A call
// made inside a turn (turnOf) is part of that turn and never waits, so a turn cannot wait on itself.
const QUIET_AFTER_TURN_MS = 3000;
const MAX_BACKGROUND_WAIT_MS = 120_000;
export function voiceBusy(now = Date.now()) {
  return (globalThis.__panTurnsRunning || 0) > 0 || now - (globalThis.__panTurnEndedAt || 0) < QUIET_AFTER_TURN_MS;
}
export async function waitForQuietVoice(signal, { pollMs = 250, maxMs = MAX_BACKGROUND_WAIT_MS } = {}) {
  if (turnOf()) return 0;
  const start = Date.now();
  while (voiceBusy() && Date.now() - start < maxMs && !signal?.aborted) await new Promise((r) => setTimeout(r, pollMs));
  return Date.now() - start;
}

/** Streams the reply's text. Throws before the first piece when the server cannot answer. */
// A voice turn's call holds the lane while it streams (model-lane.js): another turn's call waits.
export function callHubLlmStream(prompt, maxTokens, signal, usageOut = null, temperature = null, slot = VOICE_SLOT) {
  return slot === VOICE_SLOT ? inLane(() => callHubLlmStreamNow(prompt, maxTokens, signal, usageOut, temperature, slot), signal)
    : backgroundYields(prompt, maxTokens, signal, usageOut, temperature);
}

// A background call that is already running when he starts talking gives way (board 1179): it only
// waited before it began, so a long one (consolidation 40 s, the smart steward 14 s) kept reading on
// the same cores through his turns (Dec 7: 5.7 s and 6.0 s of a live turn). It is stopped the moment a
// turn runs, waits for quiet, and starts again; its reply is held whole and given at the end, so a
// restart never repeats words to the caller. After BG_RESTARTS restarts it runs to the end.
//
// Each pass waits for quiet first and only then starts the watch (Dec 10). Before, the watch began
// while the pass was still waiting, saw his turn and stopped the wait itself, so all 4 restarts went
// about 250 ms apart inside one turn (Dec 9, 03:49 to 03:52 UTC, six times) and the call then ran to
// the end beside his next turn: the overlap this was meant to stop. A wait that gave up after
// MAX_BACKGROUND_WAIT_MS with a turn still running runs to the end, as before the give-way existed.
export const BG_RESTARTS = 4;
const BG_CHECK_MS = 200;
export const turnRunning = () => (globalThis.__panTurnsRunning || 0) > 0;
export async function* backgroundYields(prompt, maxTokens, signal, usageOut = null, temperature = null, { busy = turnRunning, call = callHubLlmStreamNow, restarts = BG_RESTARTS, wait = waitForQuietVoice } = {}) {
  // A call made inside a turn is part of that turn (as in waitForQuietVoice): it never gives way to itself.
  if (turnOf()) restarts = 0;
  for (let attempt = 0; ; attempt++) {
    await wait(signal);
    const ctl = new AbortController();
    const stopAll = () => ctl.abort();
    if (signal?.aborted) ctl.abort();
    signal?.addEventListener?.('abort', stopAll, { once: true });
    let gaveWay = false;
    const watch = attempt < restarts && !busy() ? setInterval(() => { if (busy()) { gaveWay = true; ctl.abort(); } }, BG_CHECK_MS) : null;
    const parts = [];
    try {
      for await (const piece of call(prompt, maxTokens, ctl.signal, usageOut, temperature, BACKGROUND_SLOT)) parts.push(piece);
    } catch (e) {
      if (!(gaveWay && !signal?.aborted)) throw e;
    } finally {
      if (watch) clearInterval(watch);
      signal?.removeEventListener?.('abort', stopAll);
    }
    if (gaveWay && !signal?.aborted) {
      console.log(`[hub-llm] a background call gave way to a live turn (restart ${attempt + 1} of ${restarts})`);
      continue;   // the next pass waits for quiet first
    }
    if (parts.length) yield parts.join('');
    return;
  }
}
// A background call has waited for quiet already (backgroundYields), so this never waits.
async function* callHubLlmStreamNow(prompt, maxTokens, signal, usageOut = null, temperature = null, slot = VOICE_SLOT) {
  if (slot === VOICE_SLOT) { _lastPrompt = prompt; _lastUse = Date.now(); }
  let resp;
  try {
    resp = await fetch(`http://127.0.0.1:${portFor(slot)}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: prompt }],
        stream: true,
        max_tokens: maxTokens,
        cache_prompt: true,
        id_slot: 0,
        chat_template_kwargs: { enable_thinking: false },
        stream_options: { include_usage: true },
        ...(typeof temperature === 'number' ? { temperature } : {}),
      }),
      signal,
    });
  } catch (e) {
    if (e?.name !== 'AbortError') markHubLlmDown(slot);
    throw e;
  }
  if (!resp.ok) { markHubLlmDown(slot); throw new Error(`hub model server ${resp.status}`); }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let timings = null;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.usage && usageOut) { usageOut.input_tokens = j.usage.prompt_tokens || 0; usageOut.output_tokens = j.usage.completion_tokens || 0; }
        if (j.timings) timings = j.timings;
        const piece = j.choices?.[0]?.delta?.content;
        if (piece) yield piece;
      }
    }
  } finally {
    // cancel() gives a promise that fails when the stream was stopped (a give-way): caught here, it
    // was an unhandled rejection in the hub log on a give-way (Dec 10).
    try { reader.cancel()?.catch?.(() => {}); } catch {}
    // Read fresh vs from the cache for this turn (board 1171). The server sends its timings with
    // the last chunk; a caller that stopped early gets none, and nothing is logged.
    if (timings) noteReads({ server: 'hub', slot, model: hubLlmModel(), ...readsFromTimings(timings) });
    // A finished voice turn: keep its slot on disk now and then, for after a restart (board 1173).
    if (timings && slot === VOICE_SLOT) keepVoiceSlot(HUB_LLM_PORT, 'hub').catch(() => {});
  }
}

// Keep warm (Dec 4, board 1216), like the voice reader (voice-reader.js keepReaderWarm). In the car
// his first question after a quiet night read at 15 tokens a second, 44 s, because the machine had
// put this model's memory on the disk. Every 2 minutes with no voice turn, the voice server reads
// its last prompt again (a cache hit) and writes one token: one step of the model, about 50 to 300
// ms of CPU, and it touches all of the model so none of it is put away. A step that takes seconds
// means it had gone cold: cold-alert.js says so with the memory picture.
const WARM_EVERY_MS = 2 * 60_000;
let _lastPrompt = '';
let _lastUse = 0;
let _warmTimer = null;
export function keepHubWarm() {
  if (_warmTimer) return;
  _warmTimer = setInterval(async () => {
    if (!hubLlmModel() || Date.now() - _lastUse < WARM_EVERY_MS - 5_000 || voiceBusy()) return;
    const t0 = Date.now();
    try {
      const r = await fetch(`http://127.0.0.1:${HUB_LLM_PORT}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: _lastPrompt || 'Hello.' }], max_tokens: 1, cache_prompt: true, id_slot: 0,
          temperature: 0, chat_template_kwargs: { enable_thinking: false } }),
        signal: AbortSignal.timeout(90_000),
      });
      await r.text();
      if (!r.ok) return;
      const { noteWarmStep } = await import('./cold-alert.js');
      noteWarmStep('hub model server (Gemma)', Date.now() - t0);
    } catch {}
  }, WARM_EVERY_MS);
  _warmTimer.unref?.();
}


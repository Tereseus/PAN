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

export const HUB_LLM_PORT = 7788;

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

// A server that refused a connection is not asked again for a minute: the turn goes to Ollama.
let _downUntil = 0;
export function hubLlmUsable(model) {
  return !!model && hubLlmModel() === model && Date.now() > _downUntil;
}
export function markHubLlmDown() { _downUntil = Date.now() + 60_000; }

/** Streams the reply's text. Throws before the first piece when the server cannot answer. */
// Two slots (steward.js -np 2): slot 0 is his voice turns, slot 1 every other caller of the same model
// (smart steward, consolidation, task reconcile...). Before Nov 30 those went to Ollama, which kept a
// second copy of the model loaded for good next to this one while the hub was short of memory, and a
// background prompt in slot 0 would push out the voice prompt start this server keeps.
export const VOICE_SLOT = 0;
export const BACKGROUND_SLOT = 1;
export async function* callHubLlmStream(prompt, maxTokens, signal, usageOut = null, temperature = null, slot = VOICE_SLOT) {
  let resp;
  try {
    resp = await fetch(`http://127.0.0.1:${HUB_LLM_PORT}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: prompt }],
        stream: true,
        max_tokens: maxTokens,
        cache_prompt: true,
        id_slot: slot,
        chat_template_kwargs: { enable_thinking: false },
        stream_options: { include_usage: true },
        ...(typeof temperature === 'number' ? { temperature } : {}),
      }),
      signal,
    });
  } catch (e) {
    if (e?.name !== 'AbortError') markHubLlmDown();
    throw e;
  }
  if (!resp.ok) { markHubLlmDown(); throw new Error(`hub model server ${resp.status}`); }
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
    try { reader.cancel(); } catch {}
    // Read fresh vs from the cache for this turn (board 1171). The server sends its timings with
    // the last chunk; a caller that stopped early gets none, and nothing is logged.
    if (timings) noteReads({ server: 'hub', slot, model: hubLlmModel(), ...readsFromTimings(timings) });
  }
}

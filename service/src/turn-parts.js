// A turn's time in the parts he can see when he taps a reply (the owner, Nov 28: "just say phone
// time, hub time, cloud model time"). The hub's part comes from the turn's steps (voice-timing.js
// startSteps / step); the phone adds its own part (hearing him stop, sending the sound, the way
// back) and the pauses while speaking. Which model answered comes from llm-fallback.js (onModel).

// The steps that are a model working; every other step is the hub's own work.
const MODEL_STEPS = new Set(['voice_model_first_words', 'voice_model_gave_up', 'projects_answer', 'first_words_sent', 'reply_done']);

const answered = new Map();
/** The model that answered this turn: the last one that committed (a backup after the voice model). */
export function noteAnswer(turn, model) {
  if (!turn || !model) return;
  answered.set(turn, String(model));
  if (answered.size > 200) answered.delete(answered.keys().next().value);
}
export function answeredBy(turn) { return answered.get(turn) || null; }

/**
 * The version in a Claude model id: "claude-sonnet-5-5" and "anthropic/claude-sonnet-5.5" -> "5.5",
 * "claude-haiku-4-5-20251001" -> "4.5" (the date is not a version). '' when the id has none.
 */
export function claudeVersion(id) {
  const m = String(id || '').match(/(?:haiku|sonnet|opus|fable)[-.](\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/i);
  return m ? (m[2] ? `${m[1]}.${m[2]}` : m[1]) : '';
}

/** A model id in plain words. A Claude model says its version (the owner asked for it, Dec 6). */
export function modelName(id) {
  const m = String(id || '');
  if (!m) return '';
  if (/syrinx/i.test(m)) return 'Syrinx, the voice model';
  const v = claudeVersion(m);
  const claude = (family) => `Claude ${family}${v ? ' ' + v : ''}`;
  if (/haiku/i.test(m)) return claude('Haiku');
  if (/sonnet/i.test(m)) return claude('Sonnet');
  if (/opus/i.test(m)) return claude('Opus');
  if (/fable/i.test(m)) return claude('Fable');
  if (/^cli:codex/.test(m)) return 'Codex';
  if (/^cli:agy/.test(m)) return 'Gemini';
  if (/pan-gemma/i.test(m)) return 'Gemma, tuned (on your computer)';
  if (/gemma/i.test(m)) return 'Gemma (on your computer)';
  if (/pan-phi|phi/i.test(m)) return 'Phi (on your computer)';
  if (/granite/i.test(m)) return 'Granite (on your computer)';
  return m.replace(/^[a-z]+:/, '').replace(/:latest$/, '');
}

// WHERE EACH PART RAN (the owner, Nov 28: name every part by where it ran: Phone, Hub, Cloud).
// phone: the device answered on its own. hub: the hub's own models (ollama:, reader:, the
// translator) and the code paths. cloud: anything that leaves his machines (Claude on his login,
// Codex, Antigravity, OpenRouter, Gemini, Cerebras and any other outside one).
const PHONE_ID = /^(?:phone|device|on-?device|nano):/i;
const HUB_ID = /^(?:ollama|reader|local|hub|translate|madlad|whisper|parakeet):/i;
const CLOUD_ID = /^(?:anthropic|sdk|cli|openrouter|gemini|groq|openai|cerebras|deepseek|together|fireworks|xai|perplexity|azure|bedrock|vertex|cohere|custom):|claude|gpt-|gemini|haiku|sonnet|opus|codex/i;
// An Ollama tag with no prefix ('pan-gemma-r4:latest', 'qwen3:4b') is the hub's own.
const HUB_TAG = /:latest$|^(?:pan-|syrinx|gemma|phi|granite|qwen|llama|mistral|smollm|lfm)[\w.-]*(?::[\w.-]+)?$/i;
export const TIERS = Object.freeze({ phone: 'Phone', hub: 'Hub', cloud: 'Cloud' });

/** Where a model id runs: 'phone', 'hub' or 'cloud'; null for no id. */
export function tierOf(id) {
  const m = String(id || '').trim();
  if (!m) return null;
  if (PHONE_ID.test(m)) return 'phone';
  if (HUB_ID.test(m)) return 'hub';
  if (CLOUD_ID.test(m)) return 'cloud';
  if (HUB_TAG.test(m)) return 'hub';
  return 'cloud';
}

/** His name for a model without the old "(on your computer)": the tier says where now. */
export function shortModelName(id) {
  return modelName(id).replace(/\s*\(on your computer\)$/, '');
}

/** "Hub: Gemma, tuned", "Cloud: Claude Haiku", "Phone: ...". */
export function tierLabel(id) {
  const tier = tierOf(id);
  return tier ? `${TIERS[tier]}: ${shortModelName(id)}` : '';
}

// The paths answered by code on the hub, no model (router.js notePath): the clock, the project
// list from the notes, the navigation fast path, where the last picture came from.
export const CODE_PATHS = new Set(['clock', 'project_list', 'navigate', 'look_source', 'timer', 'safety', 'his_save', 'lookup_source', 'media']);
export const NO_MODEL = 'No model: worked out by code';
const NO_MODEL_LABEL = 'Hub: no model, worked out by code';

const WHY = {
  clock: 'the time, read off the clock by code',
  project_list: 'a project list, read off the notes by code',
  navigate: 'directions: the place was read off your words and the phone opened the map',
  look_source: 'where the last picture came from, from what the hub keeps',
  timer: 'a timer or alarm: the length or time was read off your words and the phone set it',
  safety: 'a safety rule: paying, deleting, sharing or unlocking is a no, and a message is read back for you to send',
  his_save: 'a note or report you asked for, kept by code',
  phone: 'the phone answered on its own',
  reader: 'the voice model answered, as it does most lines',
  reader_retry: 'the voice model answered on a second try',
  reader_failed: 'the voice model failed, the backup answered',
  ring: 'a timer was ringing; the hub model said whether to stop it',
  mute: 'you told ΠAN to go quiet',
  claude_quiet: 'you were dictating to Claude, so ΠAN stayed quiet',
  camera: 'it needed a look through the camera',
  camera_short: 'the camera was asked for twice, the bigger model answered from your words',
  person: 'a turn from another person on this ΠAN',
  person_message: 'a message for someone else on this ΠAN',
  person_thread: 'a line for a thread, read by code',
  person_refused: 'not theirs to ask, so no answer',
  world: 'a question that needs knowledge went to the bigger model',
  world_cloud: 'a plain question about the world went to a fast cloud model, with nothing of yours in it',
  self: 'a question about ΠAN or you went to the bigger model',
  kind: 'handed to the bigger model',
  reread: 'the bigger model read the talk again',
  tool: 'live data, answered by the bigger model',
  think: 'the voice model handed it up',
  search: 'the bigger model helped find a word',
  project: 'a project question',
  project_list: 'a project list',
  problem: 'a laid out problem went to the smart model',
  translate: 'translation',
  cloud_fallback: 'the voice model missed its time, the backup answered',
  full: 'no voice model, the full prompt answered',
};

/** Plain words for why, when the path has none: by where the answer came from. */
function whyByTier(tier, id) {
  if (tier === 'phone') return WHY.phone;
  if (/syrinx|^reader:/i.test(String(id || ''))) return WHY.reader;
  if (tier === 'cloud') return 'answered by a model outside your machines';
  if (tier === 'hub') return 'answered by a model on the hub';
  return 'answered on the hub';
}

/**
 * { hub_ms, hear_ms, checks_ms, first_out_ms, model_first_ms, model_whole_ms, model, model_id, why,
 *   tier, model_tier_label }
 * from the steps [[name, ms since the turn arrived, ms the step took], ...], the turn's timing
 * (turnTimings: path, model) and the model that answered. Missing parts are left out.
 * tier: 'phone' | 'hub' | 'cloud', where the answer was made. A code path (CODE_PATHS) is 'hub'
 * with model NO_MODEL whatever model ran earlier in the turn: code said the answer.
 */
export function turnParts(steps = [], timing = {}, answer = null) {
  if (!Array.isArray(steps) || !steps.length) return null;
  let hubBefore = 0, hubAll = 0, hear = 0, firstOut = null, done = null, gaveUp = false;
  for (const [name, at, took] of steps) {
    if (name === 'first_words_sent' && firstOut == null) firstOut = at;
    if (name === 'reply_done') done = at;
    if (name === 'voice_model_gave_up') gaveUp = true;
    if (MODEL_STEPS.has(name)) continue;
    hubAll += took;
    if (firstOut == null) hubBefore += took;
    if (name === 'hub_hears_again') hear += took;
  }
  const out = { hub_ms: hubBefore };
  if (hear) { out.hear_ms = hear; out.checks_ms = Math.max(0, hubBefore - hear); }
  if (firstOut != null) { out.first_out_ms = firstOut; out.model_first_ms = Math.max(0, firstOut - hubBefore); }
  if (done != null) out.model_whole_ms = Math.max(0, done - hubAll);
  const id = answer || timing?.model || null;
  if (id) { out.model_id = id; out.model = modelName(id); }
  const path = timing?.path;
  const why = gaveUp ? WHY.cloud_fallback : WHY[path];
  if (why) out.why = why;
  Object.assign(out, whereItRan(path, id, timing));
  // A model asked earlier in a code turn (the ringing timer's yes or no) did not say the answer.
  if (out.model === NO_MODEL) delete out.model_id;
  if (!out.why) out.why = whyByTier(out.tier, id);
  return out;
}

/** { tier, model_tier_label } for a turn's path and answering model; a code path wins. */
export function whereItRan(path, id, timing = {}) {
  if (CODE_PATHS.has(path) || timing?.by_code) return { tier: 'hub', model_tier_label: NO_MODEL_LABEL, model: NO_MODEL };
  if (path === 'phone' || timing?.on_phone) return { tier: 'phone', model_tier_label: id ? tierLabel(`phone:${String(id).replace(PHONE_ID, '')}`) : 'Phone: answered on the phone' };
  const tier = tierOf(id);
  if (!tier) return { tier: 'hub', model_tier_label: 'Hub: no model' };
  return { tier, model_tier_label: tierLabel(id) };
}

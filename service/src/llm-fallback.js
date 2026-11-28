// PAN AI backend fallback chain — task #996.
//
// Today every router call goes to a SINGLE backend (the `ai_model` setting,
// currently `cerebras:qwen-3-235b`). When Cerebras rate-limits, throws 5xx,
// times out, or sideways-DNSs, the user gets:
//   • streaming: empty `chunk` + "Something went wrong"
//   • non-streaming: "PAN is having trouble thinking right now. Try again."
//   • phone: same string spoken via TTS — user thinks PAN is broken
//
// This wrapper iterates a chain of backends and retries on transient errors,
// emitting telemetry so the dashboard can show "running on backup".
//
// Default chains are now BUILT FROM model_selections at runtime (see
// _buildDefaultChain below) instead of hardcoded. The user sets
// reasoning_cloud / chat_cloud_fallback / chat_local in the dashboard
// and both chains pick up the new choices on next call.
//
// Why this matters: the old hardcoded `ollama:qwen2.5:14b` was wrong for
// this user's hardware (CPU-only mini PC) — 14B params is ~3 min/query.
// The registry now picks `chat_local` which seeds to `qwen3:4b`, the
// model actually pulled on the local Ollama box and realistic for CPU inference.
//
// Retriable errors (will trigger fallback):
//   • HTTP 429 (rate limit)
//   • HTTP 5xx
//   • network: ECONNREFUSED, ETIMEDOUT, ENOTFOUND, fetch failed
//   • AbortError that did NOT come from the caller's externalSignal (i.e. our
//     internal per-attempt timeout, not user cancel)
//
// Non-retriable errors (caller gets the first failure):
//   • HTTP 400  — bad prompt, won't be fixed by retry
//   • HTTP 401 / 403 — auth, won't be fixed by retry
//   • content-policy refusal text in body
//   • external abort (user said "cancel" / new utterance)
//
// Streaming policy:
//   • Fallback only fires on initial connect failure (before any chunk is yielded).
//   • Mid-stream failure after >=1 chunk → propagate as truncated (don't switch
//     mid-stream — corrupts the chunk sequence). Caller can decide.

import { insert, get, getModelForPurpose, getOllamaUrl } from './db.js';
import { askAI, askAIStream, getModelForCaller } from './llm.js';
import { noteFault } from './fault-reports.js';

// Build a default chain by reading model_selections. Strict order:
//   voice       → reasoning_cloud → chat_cloud_fallback → chat_local
//   background  → chat_local only. No cloud in the background (INTUITION-STATE-ENGINE.md
//                 step 3): a background job that fell back to the cloud spent the free
//                 quota the voice path lives on. A background job with no local model
//                 waits for one; it is background.
// Each entry is collapsed back into the provider-prefixed name format
// the rest of the LLM dispatch path expects (e.g. "gemini:gemini-3.5-flash-lite",
// "ollama:qwen3:4b", "claude-haiku-4-5-20251001").
function _formatModelRef(sel) {
  if (!sel) return null;
  const p = String(sel.provider || '').toLowerCase();
  // Local Ollama on any device → prefix "ollama:" (the dispatcher in
  // llm.js routes via getOllamaUrl() which picks the right device URL).
  if (p === 'ollama' || p.startsWith('ollama@')) return `ollama:${sel.model}`;
  // Cloud providers — prefix is the provider name except for Anthropic
  // (claude-*) which the dispatcher recognises by model-id prefix.
  if (p === 'groq')     return `groq:${sel.model}`;
  if (p === 'openai')   return `openai:${sel.model}`;
  if (p === 'gemini')   return `gemini:${sel.model}`;
  // anthropic (and anything else): model id alone — llm.js detects via prefix
  return sel.model;
}

function _buildDefaultChain(kind) {
  const reasoning = _formatModelRef(getModelForPurpose('reasoning_cloud'));
  const fallback  = _formatModelRef(getModelForPurpose('chat_cloud_fallback'));
  const local     = _formatModelRef(getModelForPurpose('chat_local'));
  const dedupe = (arr) => [...new Set(arr.filter(Boolean))];
  if (kind === 'background') {
    return dedupe([local]);
  }
  return dedupe([reasoning, fallback, local]);
}

// Max attempts even if chain is longer — guard against infinite loops if a user
// configures an absurd 10-entry chain.
const MAX_ATTEMPTS = 3;

// First-token watchdog for the STREAMING voice path. When the primary cloud
// backend (Cerebras) accepts the connection (HTTP 200) but then stalls without
// emitting a token — the field symptom of `token_quota_exceeded` / 429
// rate-limiting starving the account — we abort the attempt after this many ms
// and fall through to the next tier. Sized so a stall + one backup attempt still
// fit inside the phone's 30s stream cap (a healthy Cerebras first token lands in
// <1s). Applied to the streaming cloud attempts only, which today is gemini (see
// askAIStreamWithFallback): for the non-streaming backends the first `yield` is the COMPLETE answer and legitimately
// takes longer than this window (CPU Ollama inference / SDK subprocess spin-up).
const FIRST_TOKEN_TIMEOUT_MS = 7000;

// Degraded-event sliding window — fire `pan_backend_degraded` when the primary
// fails this many times in this window. Drives #468 (phone health banner).
const DEGRADED_WINDOW_MS  = 10 * 60 * 1000;
const DEGRADED_THRESHOLD  = 3;
const recentFailures = new Map(); // model -> [ts, ts, ...]

export function readChain(callerClass) {
  // callerClass: 'voice' | 'background'
  // If `ai_fallback_enabled` is explicitly "false", short-circuit: chain = [current model]
  // → behaves exactly like single-backend askAI (no retries, no degradation event).
  try {
    const enabled = get(`SELECT value FROM settings WHERE key = 'ai_fallback_enabled'`);
    if (enabled && /^"?false"?$/i.test(enabled.value)) {
      const cur = get(`SELECT value FROM settings WHERE key = 'ai_model'`);
      if (cur) return [cur.value.replace(/^"|"$/g, '')];
    }
  } catch {}

  const key = callerClass === 'background' ? 'ai_fallback_chain_background' : 'ai_fallback_chain_voice';
  try {
    const row = get(`SELECT value FROM settings WHERE key = '${key}'`);
    if (row) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length) {
        const chain = parsed.slice(0, MAX_ATTEMPTS);
        return callerClass === 'background' ? chain : _presentOnHub(chain);
      }
    }
  } catch {}
  return _buildDefaultChain(callerClass).slice(0, MAX_ATTEMPTS);
}

// THE VOICE CHAIN NAMES ONLY MODELS THE HUB HAS (Nov 28). The setting said ["ollama:gemma4:e2b"],
// a model no longer on the hub, so every backup attempt failed and Memory > Reports filled with
// "every model failed". A local model the hub's Ollama does not list (and no machine is pinned to
// in model_hosts) is dropped, and the hub's own voice picks take its place: the world model
// (voice_world_model) and the voice reader's model (voice_student_model) where Ollama has them.
// Cloud entries are left alone. The tags list is read in the background and kept 5 minutes, so
// this never waits on the network; until the first read the chain is used as it is.
const TAGS_TTL_MS = 5 * 60_000;
const _tags = { names: null, at: 0, loading: false };
const _warned = new Set();

const _norm = (n) => { const x = String(n || '').trim().toLowerCase(); return x.includes(':') ? x : `${x}:latest`; };
const _bare = (m) => String(m || '').replace(/^(?:ollama|reader):/, '');

/**
 * Pure: the chain with local models the hub does not have swapped for its voice picks.
 * @param {string[]} chain   the setting's chain
 * @param {string[]} names   model names the hub's Ollama lists
 * @param {string[]} picks   the hub's voice picks, as ollama:/reader: ids
 * @param {object}   pinned  model_hosts (model name -> machine)
 * @returns {{ chain: string[], dropped: string[] }}
 */
export function presentChain(chain, names, picks = [], pinned = {}) {
  const have = new Set((names || []).map(_norm));
  for (const p of Object.keys(pinned || {})) have.add(_norm(p));
  const here = (m) => have.has(_norm(_bare(m)));
  const dropped = chain.filter((m) => String(m).startsWith('ollama:') && !here(m));
  if (!dropped.length) return { chain, dropped };
  const kept = chain.filter((m) => !dropped.includes(m));
  const add = picks.filter(Boolean).map((p) => `ollama:${_bare(p)}`).filter((m) => here(m));
  return { chain: [...new Set([...kept, ...add])].slice(0, MAX_ATTEMPTS), dropped };
}

function _setting(key) {
  try { return String(get(`SELECT value FROM settings WHERE key = :k`, { ':k': key })?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; }
}

async function _refreshTags() {
  if (_tags.loading) return;
  _tags.loading = true;
  try {
    const url = getOllamaUrl();
    if (!url) return;
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return;
    const { models = [] } = await r.json();
    _tags.names = models.map((m) => m?.name).filter(Boolean);
    _tags.at = Date.now();
  } catch {} finally { _tags.loading = false; }
}

/** Tests: the tags list the hub's Ollama would give (null = not read yet). */
export function _setOllamaTags(names) { _tags.names = names; _tags.at = names ? Date.now() : 0; _tags.loading = !!names; }

function _presentOnHub(chain) {
  if (!chain.some((m) => String(m).startsWith('ollama:'))) return chain;
  if (!_tags.names || Date.now() - _tags.at > TAGS_TTL_MS) _refreshTags();
  if (!_tags.names) return chain;
  let pinned = {};
  try { pinned = JSON.parse(_setting('model_hosts') || '{}') || {}; } catch {}
  const { chain: out, dropped } = presentChain(chain, _tags.names, [_setting('voice_world_model'), _setting('voice_student_model')], pinned);
  if (dropped.length) {
    const sig = `${chain.join(',')}>${out.join(',')}`;
    if (!_warned.has(sig)) {
      _warned.add(sig);
      console.warn(`[llm-fallback] the voice backup chain names ${dropped.join(', ')}, not on this hub: using ${out.join(', ') || 'nothing local'} (fix the setting ai_fallback_chain_voice)`);
    }
  }
  return out.length ? out : chain;
}

// What a failed chain means, in plain words for Memory > Reports: "The backup voice model
// (gemma4:e2b) timed out after 75 s", not "every model failed" for a chain of one.
const REASON_WORDS = {
  timeout: 'timed out', network: 'could not be reached', 'rate-limit': 'was rate limited',
  'model-unknown': 'is not on this computer', 'payment-required': 'needs a paid plan', 'empty-stream': 'gave an empty answer',
  auth: 'refused the sign in', 'bad-request': 'refused the request', 'content-policy': 'refused the request',
  'missing-key': 'has no key', 'user-cancel': 'was cancelled',
};
export function failureWords(attempts = [], callerClass = 'voice') {
  const role = callerClass === 'background' ? 'background model' : 'backup voice model';
  const how = (a) => {
    const w = REASON_WORDS[a.reason] || (/^http-5/.test(a.reason || '') ? 'had a server error' : 'failed');
    const secs = Number.isFinite(a.ms) ? Math.round(a.ms / 1000) : null;
    return `${w}${a.reason === 'timeout' && secs != null ? ` after ${secs} s` : ''}`;
  };
  if (!attempts.length) return { what: `The ${role} did not answer`, detail: '' };
  if (attempts.length === 1) {
    const a = attempts[0];
    return { what: `The ${role} (${_bare(a.model)}) ${how(a)}`, detail: a.error || '' };
  }
  return { what: `All ${attempts.length} ${role}s failed`, detail: attempts.map((a) => `${_bare(a.model)} ${how(a)}`).join('; ') };
}

/**
 * Inspect an error and decide whether to fall back to the next backend.
 * Returns { retriable: bool, reason: string }.
 */
export function classifyError(err, externalSignal = null) {
  if (!err) return { retriable: false, reason: 'none' };

  // If the caller's signal fired, this is a user cancel — never retry.
  if (externalSignal && externalSignal.aborted) {
    return { retriable: false, reason: 'user-cancel' };
  }

  const name = (err.name || '').toLowerCase();
  const msg  = (err.message || String(err) || '').toLowerCase();

  // Network errors — almost always transient
  if (msg.includes('econnrefused') || msg.includes('etimedout') ||
      msg.includes('enotfound')     || msg.includes('fetch failed') ||
      msg.includes('socket hang up')|| msg.includes('network')) {
    return { retriable: true, reason: 'network' };
  }

  // Internal timeout abort (our AbortController, not external) — retriable
  if (name === 'aborterror' || msg.includes('aborted') || msg.includes('timeout')) {
    return { retriable: true, reason: 'timeout' };
  }

  // HTTP status parsing — providers throw strings like "Cerebras 429: ..." or "Cerebras 503: ..."
  const statusMatch = msg.match(/\b(4\d{2}|5\d{2})\b/);
  if (statusMatch) {
    const code = parseInt(statusMatch[1], 10);
    if (code === 429) return { retriable: true,  reason: 'rate-limit' };
    if (code >= 500)  return { retriable: true,  reason: `http-${code}` };
    if (code === 404) return { retriable: true,  reason: 'model-unknown' }; // bad model id → next backend may have it
    // 402 (Payment Required) — Cerebras returns this when the requested
    // model is on a paid tier the user isn't on. Was previously bucketed
    // into the default "unknown 4xx → break" branch, which meant the very
    // first attempt stopped the whole chain. Free-tier users got zero
    // fallback (chat reply: nothing). Treat as retriable so we move on to
    // the next backend (Claude SDK / Ollama). The provider-side billing
    // block list (_markBillingBlocked) already remembers this so subsequent
    // calls won't retry the same model.
    if (code === 402) return { retriable: true,  reason: 'payment-required' };
    if (code === 400) return { retriable: false, reason: 'bad-request' };
    if (code === 401 || code === 403) return { retriable: false, reason: 'auth' };
    return { retriable: false, reason: `http-${code}` };
  }

  // Content-policy / refusal text — same answer from other backends likely
  if (msg.includes('content policy') || msg.includes('content_policy') || msg.includes('refused')) {
    return { retriable: false, reason: 'content-policy' };
  }

  // Missing API key — switching backends might help (next one might be local)
  if (msg.includes('no ') && msg.includes('api key')) {
    return { retriable: true, reason: 'missing-key' };
  }

  // Unknown — be conservative: retry once. Caller still gets MAX_ATTEMPTS cap.
  return { retriable: true, reason: 'unknown' };
}

function recordFailure(model) {
  const now = Date.now();
  const list = (recentFailures.get(model) || []).filter(t => now - t < DEGRADED_WINDOW_MS);
  list.push(now);
  recentFailures.set(model, list);
  if (list.length >= DEGRADED_THRESHOLD) {
    // Emit degraded event — #468's banner will pick this up.
    try {
      insert(
        `INSERT INTO events (session_id, event_type, data) VALUES (:sid, :type, :data)`,
        { ':sid': 'llm-fallback', ':type': 'pan_backend_degraded', ':data': JSON.stringify({ model, failures: list.length, window_ms: DEGRADED_WINDOW_MS, source: 'llm-fallback' }) }
      );
    } catch {}
    // Reset so we don't spam — next 3 failures fire again.
    recentFailures.set(model, []);
  }
}

function logAttempt(caller, model, attemptN, fallbackReason, ok, ms) {
  // ai_usage already gets a row from askAI/askAIStream when those succeed; this
  // is the per-attempt diagnostic row so the dashboard can show the retry chain.
  // We log to events (cheap, structured) — separate from ai_usage so we don't
  // pollute token accounting with zero-token failed attempts.
  try {
    insert(
      `INSERT INTO events (session_id, event_type, data) VALUES (:sid, :type, :data)`,
      {
        ':sid': 'llm-fallback',
        ':type': 'ai_fallback_attempt',
        ':data': JSON.stringify({ caller, model, attempt_n: attemptN, reason: fallbackReason, ok, ms, source: 'llm-fallback' }),
      }
    );
  } catch {}
}

/**
 * Non-streaming fallback wrapper. Same return type as askAI (string),
 * but iterates a chain of models on retriable errors.
 *
 * @param {string} prompt
 * @param {object} opts
 * @param {string} opts.caller          — same as askAI's caller (telemetry)
 * @param {'voice'|'background'} opts.callerClass  — which chain to use (default 'voice')
 * @param {string[]} opts.chain         — override chain explicitly
 * @param {AbortSignal} opts.signal     — external cancel (user said stop)
 * @param {number} opts.timeout         — per-attempt timeout (default 15s)
 * @param {number} opts.maxTokens
 * @param {string} opts.source
 * @param {string} opts.device_id
 * @returns {Promise<string>}  — same contract as askAI. Attempts metadata is
 *   attached to opts.outMeta if the caller passed an object to receive it.
 */
export async function askAIWithFallback(prompt, opts = {}) {
  const {
    caller = 'unknown',
    callerClass = 'voice',
    chain: chainOverride,
    signal: externalSignal = null,
    outMeta = null,
    // Told which model answered (turn-parts.js: the phone's tap shows who answered the turn).
    onModel = null,
    ...passthrough
  } = opts;

  const chain = (Array.isArray(chainOverride) && chainOverride.length)
    ? chainOverride.slice(0, MAX_ATTEMPTS)
    : readChain(callerClass);

  const attempts = [];
  let lastErr = null;

  // Wall-clock budget across the entire chain. The only cap used to be the
  // per-attempt timeout, so (SDK 200s-hang) + (Ollama CPU inference) could keep
  // a voice turn "thinking" for 4 minutes. 45s fixed that.
  //
  // But 45s is now the thing that breaks local-only operation. Measured on the
  // Mini-PC (Ryzen 7 5800H, CPU-only, gemma4:e2b resident, prompt already
  // trimmed 32%): a full router turn needs MORE than 45s, so when Gemini's free
  // tier hit its 500/day cap on 2026-08-10 every request died at the ceiling —
  // the local leg was in the chain but could never finish inside it. Warm and
  // cold both measured 45.7s / 46.4s, i.e. exactly the budget, i.e. cut off.
  //
  // So scale the budget to what the chain can actually do. A local model on CPU
  // is slow but it has no quota and no vendor, which is the whole reason it is
  // the last leg. Cloud-only chains keep the tighter cap, because there a long
  // wait means something is wrong rather than something is grinding.
  const _hasLocal = chain.some((m) => String(m).startsWith('ollama:'));
  const WALL_BUDGET_MS = passthrough.totalTimeout ?? (_hasLocal ? 120_000 : 45_000);
  const wallDeadline = Date.now() + WALL_BUDGET_MS;
  delete passthrough.totalTimeout;

  // Per-attempt timeout heuristic. The router currently sends `timeout:15000`
  // which is fine for Cerebras/Claude (network) but too tight for Ollama on
  // a CPU-only mini PC. The SDK path empirically hangs at 12-14s for healthy
  // calls, so we want headroom.
  //
  // The old ollama budget was 30s, sized when chat_local was qwen3:4b (2.5GB).
  // chat_local is now gemma4:e4b (9.6GB), measured on the Mini-PC (Ryzen 7
  // 5800H, CPU-only) with a realistic ~3.6KB router prompt at num_predict 300:
  //     18.5s warm  ·  90.3s cold
  // 30s therefore failed essentially always once the model went cold or the
  // box was busy, and the fallback logged `ollama:gemma4:e4b -> timeout` on
  // every voice turn. 75s covers warm comfortably and most cold starts.
  const baseTimeout = passthrough.timeout ?? 15_000;
  const timeoutForModel = (m) => {
    if (m?.startsWith('ollama:')) return 75_000;
    return baseTimeout;
  };

  // Token ceiling — the counterpart of the same guard in
  // askAIStreamWithFallback. The streaming path got it; this one did not, so
  // every NON-streaming voice turn still hit it. That is the phone's path:
  // POST /api/v1/query -> route() -> here.
  //
  // MEASURED on the Mini-PC (Ryzen 7 5800H, gemma4:e2b already resident,
  // identical prompt, only num_predict changed):
  //     num_predict  50 -> 7.75s, all 50 tokens consumed, response EMPTY
  //     num_predict 600 -> 0.68s, answered in 8 tokens
  // The model reasons before answering. Starve the budget and the reasoning
  // eats all of it, so it emits nothing; the empty string is scored a failed
  // attempt, and the chain burns its whole 45s WALL_BUDGET_MS before giving
  // up. That is the entire reason a voice turn measured 45.6s — not compute.
  // Actual generation was 2.2s of a 45s turn.
  //
  // Give local models room to finish the thought. A short reply still stops
  // on its own at ~8 tokens, so a high ceiling costs nothing when unused.
  const maxTokensForModel = (m) => (
    m?.startsWith('ollama:')
      ? Math.max(passthrough.maxTokens ?? 300, 1200)
      : passthrough.maxTokens
  );

  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    const t0 = Date.now();
    // Honor external cancel between attempts.
    if (externalSignal && externalSignal.aborted) {
      lastErr = new Error('aborted by caller');
      lastErr.name = 'AbortError';
      break;
    }
    // Wall-clock check — if we're out of time, stop trying.
    const remaining = wallDeadline - Date.now();
    if (remaining <= 500) {
      lastErr = lastErr || new Error(`fallback chain exceeded ${WALL_BUDGET_MS}ms wall budget`);
      break;
    }
    // Per-attempt timeout = min(model-default, remaining wall budget).
    const attemptTimeout = Math.min(timeoutForModel(model), remaining);
    try {
      const text = await askAI(prompt, {
        ...passthrough, caller, model,
        timeout: attemptTimeout,
        maxTokens: maxTokensForModel(model),
      });
      const ms = Date.now() - t0;
      attempts.push({ model, ok: true, ms });
      if (i > 0) logAttempt(caller, model, i + 1, 'recovered', true, ms);
      if (outMeta && typeof outMeta === 'object') {
        outMeta.attempts = attempts;
        outMeta.model = model;
      }
      if (onModel) { try { onModel(model); } catch {} }
      return text;
    } catch (err) {
      const ms = Date.now() - t0;
      const { retriable, reason } = classifyError(err, externalSignal);
      attempts.push({ model, ok: false, ms, error: (err.message || String(err)).slice(0, 200), reason });
      logAttempt(caller, model, i + 1, reason, false, ms);
      recordFailure(model);
      lastErr = err;
      if (!retriable) break;
      // continue to next backend
    }
  }

  // All attempts exhausted — re-throw the last error so caller's existing
  // error path runs (router's "I didn't catch that — could you try again?" branch).
  const finalErr = lastErr || new Error('All backends failed');
  finalErr.attempts = attempts;
  // Memory > Reports (fault-reports.js), in plain words. A turn the caller cut is not a fault.
  if (finalErr.name !== 'AbortError') { const f = failureWords(attempts, callerClass); noteFault('models', f.what, f.detail || finalErr.message); }
  if (outMeta && typeof outMeta === 'object') outMeta.attempts = attempts;
  throw finalErr;
}

/**
 * Streaming fallback wrapper. Yields chunks. Falls back to next backend ONLY
 * if the current backend fails BEFORE yielding its first chunk. Once a chunk
 * has been yielded, we never switch mid-stream (would corrupt the sequence) —
 * instead, propagate the error and let the caller handle truncation.
 *
 * Yields: strings (text chunks). On exhaustion, throws the last error.
 *
 * @returns {AsyncGenerator<string>}
 */
export async function* askAIStreamWithFallback(prompt, opts = {}) {
  const {
    caller = 'unknown',
    callerClass = 'voice',
    chain: chainOverride,
    signal: externalSignal = null,
    // A caller with a better fallback than waiting sets a shorter one: the interpreter has the
    // hub's own translator (router.js interpretStream).
    firstTokenMs = FIRST_TOKEN_TIMEOUT_MS,
    // Holds local models to firstTokenMs too, all but the last in the chain: a sleeping voice box
    // would otherwise hold the turn for the full local budget.
    watchFirstToken = false,
    onModel = null,
    ...passthrough
  } = opts;

  const chain = (Array.isArray(chainOverride) && chainOverride.length)
    ? chainOverride.slice(0, MAX_ATTEMPTS)
    : readChain(callerClass);

  let lastErr = null;
  const attempts = [];   // failed attempts, for the plain words of a fault report

  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    const t0 = Date.now();
    if (externalSignal && externalSignal.aborted) {
      const e = new Error('aborted by caller');
      e.name = 'AbortError';
      throw e;
    }

    // Try this backend. Buffer the first chunk before yielding so a connect-time
    // failure can fall back without the consumer seeing a half-stream.
    //
    // Per-attempt AbortController (fast voice failover). Lets the first-token
    // watchdog abort THIS backend's in-flight fetch without touching sibling
    // attempts, while still forwarding the caller's external cancel (user "stop"
    // / new utterance) down to the underlying stream.
    const attemptController = new AbortController();
    let fwdAbort = null;
    if (externalSignal) {
      if (externalSignal.aborted) attemptController.abort();
      else {
        fwdAbort = () => { try { attemptController.abort(); } catch {} };
        externalSignal.addEventListener('abort', fwdAbort, { once: true });
      }
    }

    // First-token watchdog — streaming cloud attempts only. See the
    // FIRST_TOKEN_TIMEOUT_MS comment: a 429 already fails over on its own (the
    // fetch rejects fast, before the watchdog fires), so this only rescues the
    // "200 then stall" case that used to hang the phone the full 30s.
    // Gemini streams too (generateContentStream), and its free tier stalls the same way under
    // load: gemini-3.1-flash-lite answered 503 after 2-8 s, then once sent nothing for 81 s
    // (2026-11-03, 9 PM ET).
    const firstTokenWatchdog = /^gemini:/.test(String(model)) || (watchFirstToken && i < chain.length - 1);
    const firstTokenDeadline = Date.now() + firstTokenMs;

    let yieldedAny = false;
    let gen = null;
    try {
      // Per-attempt timeout MUST be passed explicitly. askAIStream defaults to
      // timeout=20000 and arms its own AbortController from it (llm.js:588-594).
      // routeStream passes no timeout, so passthrough.timeout was undefined and
      // every local attempt aborted at exactly 20s. The telemetry said it
      // outright: `ollama:gemma4:e4b timeout ms=20001`.
      //
      // gemma4:e4b measures ~18.5s warm / ~90s cold on the Mini-PC (Ryzen 7
      // 5800H, CPU-only) for a realistic router prompt, so it was losing that
      // race by about a second and a half and the whole voice path answered
      // "Sorry, I ran into a problem thinking that through."
      //
      // NOTE: the sibling askAIWithFallback has its own timeoutForModel/
      // attemptTimeout — those are NOT in scope here. This is a separate
      // function and previously had no per-attempt budget at all.
      const attemptTimeoutMs = /^(ollama|reader):/.test(String(model))
        ? 75_000
        : (passthrough.timeout ?? 20_000);

      // Local models need a BIGGER token budget than the cloud ones, not the
      // same. routeStream sends maxTokens:300, which is plenty for Cerebras or
      // Claude — they emit the JSON envelope tersely. gemma4 is verbose: it
      // needs ~419 tokens to close the object. At 300 it is cut off mid-JSON
      // and Ollama returns done_reason:"length" with an EMPTY response field,
      // so extractResponseField finds nothing and the chain logs "empty-stream"
      // after burning the full inference time. Measured on gemma4:e2b with the
      // real router prompt:
      //     num_predict 300  -> eval_count 300, done_reason length, response ""
      //     num_predict 1200 -> eval_count 419, done_reason stop,   valid JSON
      // This is almost certainly what made qwen3:4b look like it "returned
      // empty" too — same ceiling, not a <think> problem.
      const maxTokensForModel = /^(ollama|reader):/.test(String(model))
        ? Math.max(passthrough.maxTokens ?? 300, 1200)
        : passthrough.maxTokens;

      gen = askAIStream(prompt, {
        ...passthrough,
        timeout: attemptTimeoutMs,
        maxTokens: maxTokensForModel,
        caller, model, signal: attemptController.signal,
      });
      // Manual iteration so we can detect connect-time failure vs mid-stream.
      while (true) {
        let next;
        try {
          if (firstTokenWatchdog && !yieldedAny) {
            // Race the first token against the watchdog deadline. On timeout,
            // abort the attempt so the underlying Cerebras fetch unwinds, then
            // throw an AbortError the catch below classifies as retriable timeout
            // → advance to the next backend tier.
            const nextP = gen.next();
            nextP.catch(() => {}); // swallow the post-abort rejection we abandon
            let wdTimer = null;
            const watchP = new Promise((_, reject) => {
              wdTimer = setTimeout(() => {
                try { attemptController.abort(); } catch {}
                const e = new Error(`${model} first-token timeout ${firstTokenMs}ms`);
                e.name = 'AbortError';
                reject(e);
              }, Math.max(0, firstTokenDeadline - Date.now()));
            });
            try {
              next = await Promise.race([nextP, watchP]);
            } finally {
              clearTimeout(wdTimer);
            }
          } else {
            next = await gen.next();
          }
        } catch (err) {
          // If nothing yielded yet, classify and maybe fall back.
          if (!yieldedAny) {
            const ms = Date.now() - t0;
            const { retriable, reason } = classifyError(err, externalSignal);
            logAttempt(caller, model, i + 1, reason, false, ms);
            recordFailure(model);
            attempts.push({ model, ms, reason, error: (err.message || String(err)).slice(0, 200) });
            lastErr = err;
            if (!retriable) throw err;
            // break inner while to advance outer for-loop
            break;
          }
          // Mid-stream failure — propagate (truncated). Don't switch backends.
          throw err;
        }
        if (next.done) {
          // Generator finished. If we yielded at least one chunk we're done.
          if (yieldedAny) {
            const ms = Date.now() - t0;
            if (i > 0) logAttempt(caller, model, i + 1, 'recovered', true, ms);
            return;
          }
          // Generator returned without yielding anything — treat as connect failure
          const ms = Date.now() - t0;
          logAttempt(caller, model, i + 1, 'empty-stream', false, ms);
          recordFailure(model);
          attempts.push({ model, ms, reason: 'empty-stream' });
          lastErr = new Error(`${model} returned empty stream`);
          break;
        }
        // Got a chunk — commit to this backend.
        if (!yieldedAny && onModel) { try { onModel(model); } catch {} }
        yieldedAny = true;
        yield next.value;
      }
      // If we got here without returning, we broke out due to connect failure → try next backend
      if (yieldedAny) return; // safety; logically unreachable
    } catch (err) {
      // Either rethrown from inside or thrown by external code (e.g. non-retriable)
      throw err;
    } finally {
      // A consumer that stops reading early (routeStream breaks out once it knows the reply is a
      // world question, [THINK], [CAMERA] or [MUTE]) leaves this generator at its yield; nothing
      // reached the model call, so the model server went on writing the unused reply. The voice
      // reader did that for about 1.4 s and the next turn waited behind it: reader first token
      // 1,944 ms after a cut turn vs 533 ms after a whole one (hub log, 2026-11-24, 108 world turns).
      // Close the attempt here: the abort ends the HTTP request, return() runs its cleanup.
      try { attemptController.abort(); } catch {}
      if (gen) gen.return(undefined).catch(() => {});
      // Detach the forwarded-abort listener so listeners don't accumulate across
      // chain iterations (and so a later external abort can't fire a stale one).
      if (externalSignal && fwdAbort) {
        try { externalSignal.removeEventListener('abort', fwdAbort); } catch {}
      }
    }
  }

  const finalErr = lastErr || new Error('All streaming backends failed');
  if (finalErr.name !== 'AbortError') { const f = failureWords(attempts, callerClass); noteFault('models', f.what, f.detail || finalErr.message); }
  throw finalErr;
}

export default {
  askAIWithFallback,
  askAIStreamWithFallback,
  classifyError,
};

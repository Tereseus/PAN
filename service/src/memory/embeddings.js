// PAN Embeddings — local Ollama embeddings with graceful fallback
//
// Uses qwen3-embedding (1024 dimensions) via Ollama.
// 0.6B params, 100+ languages, ~0.5 GB download.
// Falls back to simple TF-IDF-like keyword vectors when Ollama is down.

import { getOllamaUrl, getModelForPurpose } from '../db.js';

// The embedding model is part of the data contract — every event_embeddings
// row in the DB is wedded to its dim. We do NOT silently substitute another
// embedding tag (the 4B/8B variants have different dimensions; swapping
// would corrupt search ranking).
//
// Reading from the model_selections table (purpose='embedding') so the
// user can re-point to a different model via the dashboard without code
// changes. If the table read fails (cold boot before db.js initializes),
// we fall back to the canonical defaults below — same values the table
// is seeded with.
//
// Decision history: 1024-dim is the deliberate choice from an earlier
// design session. Diminishing returns past ~1024-dim on PAN's recall
// workload (short events, conversational text). Do not change EMBED_DIM
// without rebuilding event_embeddings from scratch.
const EMBED_FALLBACK_MODEL = 'qwen3-embedding:0.6b';
const EMBED_FALLBACK_DIM   = 1024;

function _getEmbedSelection() {
  const sel = getModelForPurpose('embedding');
  return {
    model: sel?.model || EMBED_FALLBACK_MODEL,
    dim:   sel?.dim   || EMBED_FALLBACK_DIM,
  };
}

// Backwards-compat exports — other files still import these names. Both
// now resolve via the registry on every call so the user updating the
// table is picked up without a Craft restart.
const EMBED_MODEL = _getEmbedSelection().model;
const EMBED_DIM   = _getEmbedSelection().dim;

let ollamaAvailable = null; // null = unknown, true/false = cached
let ollamaLastCheck = 0;    // ms timestamp of last availability check
const OLLAMA_RECHECK_MS = 60_000; // re-probe Ollama every 60s when it's down

// Resolve which Ollama URL actually has EMBED_MODEL installed.
//
// Order:
//   1. Scout's device_models registry — if a connected device reports
//      that specific model name, use its URL. This is the new source of
//      truth (table-driven, populated from /api/tags on each enrolled
//      device).
//   2. Fall back to getOllamaUrl() — covers cold-boot before Scout has
//      run, and the operator-set PAN_OLLAMA_URL env var path.
//
// Returns { url, model, viaRegistry: bool } so callers can log whether
// the device_models table is doing its job.
// Does this host actually have the embedding model? Cached briefly, because
// embed() is called thousands of times during a backfill and /api/tags per
// call would be absurd.
const _HAS_MODEL_TTL_MS = 60_000;
const _hasModelCache = new Map();   // url -> { ok, ts }

async function _hasModel(url) {
  const hit = _hasModelCache.get(url);
  if (hit && Date.now() - hit.ts < _HAS_MODEL_TTL_MS) return hit.ok;
  let ok = false;
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const data = await res.json();
      ok = !!data.models?.some((m) => m.name === EMBED_MODEL);
    }
  } catch { ok = false; }
  _hasModelCache.set(url, { ok, ts: Date.now() });
  return ok;
}

let _loggedHostSwitch = false;

async function _resolveEmbedTarget() {
  // ollama_url first: it is what GAME MODE switches. Asking Scout first sent embeddings to
  // any device carrying the model, so the moment Mint got qwen3-embedding (2026-11-02) the
  // hub pinned it on Mint's GPU while game mode had handed the card to someone else.
  const primary = getOllamaUrl();
  if (primary && await _hasModel(primary)) return { url: primary, model: EMBED_MODEL, viaRegistry: false };

  try {
    // Lazy import so we don't pull all of scout.js into the embedding hot
    // path before Craft has finished booting. After the first call Node
    // caches the module, so subsequent calls are a single property lookup.
    const scout = await import('../scout.js').catch(() => null);
    if (scout?.findDeviceWithModel) {
      const hit = scout.findDeviceWithModel(EMBED_MODEL);
      // Not a machine he has taken ΠAN off (Models tab, Machines; pan_mint_gpu_allowed). When the
      // hub was busy its own /api/tags check timed out and this pinned the embedder on the Mint's
      // card, 1.2 GB with no expiry, while WoE benchmarks had the card (Nov 24 and again Nov 25).
      const cs = hit ? await import('../compute-store.js').catch(() => null) : null;
      if (hit && (!cs?.pinAllowed || cs.pinAllowed(hit.url))) return { url: hit.url, model: hit.model, viaRegistry: true };
    }
  } catch {}

  // VERIFY THE FALLBACK. It used to be returned blind.
  //
  // Scout is unavailable inside the backfill WORKER THREAD (its own module
  // registry, no usable DB handle), so this fallback is the path the worker
  // ALWAYS takes. getOllamaUrl() follows the ollama_url setting, which GAME
  // MODE points at Mint — and Mint carries only the chat model, never the
  // embedding one. So the worker asked a host with no embedding model, failed
  // 5 times, backed off to 30 minutes, and repeated. Meanwhile a direct
  // embed() on the main thread succeeded, because THAT path reached Scout.
  // That split is why 74,000 events sat unembedded while embed() tested fine.
  //
  // The hub always has the embedding model, so it is the honest last resort.
  const fallback = getOllamaUrl();
  if (await _hasModel(fallback)) return { url: fallback, model: EMBED_MODEL, viaRegistry: false };

  const hub = 'http://localhost:11434';
  if (fallback !== hub && await _hasModel(hub)) {
    if (!_loggedHostSwitch) {
      console.log(`[PAN Memory] ${fallback} has no ${EMBED_MODEL} — embedding on the hub (${hub}) instead`);
      _loggedHostSwitch = true;
    }
    return { url: hub, model: EMBED_MODEL, viaRegistry: false, viaHubFallback: true };
  }
  return { url: fallback, model: EMBED_MODEL, viaRegistry: false };
}

let _loggedMissing = false; // throttle the "model not installed" hint to once per process

// Check if Ollama is running and has the EXACT embedding model installed.
// Strict match — see EMBED_MODEL comment above for why we don't accept
// "any qwen3-embedding:*" tag.
async function checkOllama() {
  try {
    const { url } = await _resolveEmbedTarget();
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return false;
    const data = await res.json();
    const hasExact = data.models?.some(m => m.name === EMBED_MODEL);
    if (!hasExact) {
      if (!_loggedMissing) {
        const installed = data.models?.map(m => m.name).join(', ') || '(none)';
        console.log(`[PAN Memory] Ollama at ${url} reachable but ${EMBED_MODEL} not installed. Currently has: ${installed}. Run on that device: ollama pull ${EMBED_MODEL}`);
        _loggedMissing = true;
      }
      return false;
    }
    _loggedMissing = false; // reset so a future uninstall re-logs once
    return true;
  } catch {
    return false;
  }
}

// Get embedding from Ollama. EXACT model match required.
// timeout: 3s default keeps query-time searches snappy; write path passes 30s.
// maxChars: how much of the text to send. 8000 chars is safe for prose but NOT
// for dense text (logs, JSON, code), where the tokenizer can run past
// qwen3-embedding's 4,096-token context. Ollama then answers
//   HTTP 500 {"error":"the input length exceeds the context length"}
// which is a rejection of THIS ROW, not an outage. Callers that need to tell the
// two apart read err.contextOverflow / err.status on the thrown error.
async function embedOllama(text, timeout = 3000, maxChars = 8000) {
  const { url, model } = await _resolveEmbedTarget();
  const res = await fetch(`${url}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // keep_alive: -1 pins the embedding model in memory, the same way
    // analyzeImage pins the vision model (llm.js:936).
    //
    // Without it, semantic search dies permanently rather than intermittently.
    // Measured on the Mini-PC 2026-08-25: a warm embedding takes 138-187ms, a
    // cold one 3,637ms. memory-search.js gives the query embedding a 500ms
    // budget. So once Ollama evicts the model, the next search goes cold,
    // blows the budget, and falls back to FTS — and because it fell back, that
    // path never warms the model again. It stays cold forever. That is why
    // every /api/v1/memory/search result came back vecRank=null instead of
    // failing now and then.
    body: JSON.stringify({ model, prompt: text.slice(0, maxChars), keep_alive: -1 }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    let body = '';
    try { body = await res.text(); } catch {}
    const err = new Error(`Ollama ${res.status}${body ? ': ' + body.slice(0, 160) : ''}`);
    err.status = res.status;
    err.body = body;
    err.contextOverflow = /context length|too long|exceeds/i.test(body);
    throw err;
  }
  const data = await res.json();
  return data.embedding; // float64 array, EMBED_DIM length
}

// Simple fallback: hash-based pseudo-embedding (deterministic, fast, no ML)
// Not semantic but enables exact/near-exact match and basic dedup
function embedFallback(text) {
  const tokens = text.toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 2);

  const vec = new Float32Array(EMBED_DIM);
  for (const token of tokens) {
    // Hash each token to a position and accumulate
    let hash = 0;
    for (let i = 0; i < token.length; i++) {
      hash = ((hash << 5) - hash + token.charCodeAt(i)) | 0;
    }
    const pos = Math.abs(hash) % EMBED_DIM;
    vec[pos] += 1;
    // Also set neighboring positions for some spread
    vec[(pos + 1) % EMBED_DIM] += 0.5;
    vec[(pos + 2) % EMBED_DIM] += 0.25;
  }

  // Normalize to unit vector
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < EMBED_DIM; i++) vec[i] /= norm;

  return Array.from(vec);
}

// Public API — get embedding for text
async function embed(text) {
  const now = Date.now();

  // Initial check or periodic recheck when Ollama is down
  if (ollamaAvailable === null || (!ollamaAvailable && now - ollamaLastCheck > OLLAMA_RECHECK_MS)) {
    ollamaLastCheck = now;
    ollamaAvailable = await checkOllama();
    if (ollamaAvailable) {
      console.log('[PAN Memory] Ollama connected — using neural embeddings');
    } else {
      console.log('[PAN Memory] Ollama unavailable — using keyword embeddings (run `ollama serve` for neural embeddings)');
    }
  }

  if (ollamaAvailable) {
    try {
      return await embedOllama(text);
    } catch (err) {
      console.error('[PAN Memory] Ollama embed failed, falling back:', err.message);
      ollamaAvailable = false;
      ollamaLastCheck = Date.now();
    }
  }

  return embedFallback(text);
}

// Query-time embedding from the real model only, or null, within timeoutMs in all
// (host lookup included). Unlike embed(), it never hands back the keyword fallback:
// those vectors live in a different space from the stored ones, so a nearest-
// neighbour search with one returns noise that looks like results.
async function embedQuery(text, timeoutMs = 1500) {
  const q = String(text || '').trim();
  if (!q) return null;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  const work = embedOllama(q, timeoutMs, 2000).catch(() => null);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Cosine similarity between two vectors
function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

// Serialize embedding to SQLite BLOB
function toBlob(embedding) {
  const arr = new Float32Array(embedding);
  return Buffer.from(arr.buffer);
}

// Deserialize BLOB to float array
function fromBlob(blob) {
  if (!blob) return null;
  const arr = new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  return Array.from(arr);
}

// Reset Ollama status (call after `ollama serve` starts)
function resetOllamaStatus() {
  ollamaAvailable = null;
}

// ── Write-path probe gate ─────────────────────────────────────────────────
// Used by embedEvent / backfill. Returns the embedding vector or null.
// NEVER falls back to embedFallback — null means "skip this row".
// After 5 consecutive probe/embed failures, backs off 30s before retrying.
let _wConsecFails = 0;
let _wBackoffUntil = 0;
let _wProbeOk = null;  // null = unknown; true/false = last known state
let _wProbeTs = 0;
let _wProbePromise = null;  // shared in-flight probe — concurrent workers join instead of duplicate-probing
const _W_PROBE_TTL_MS = 5_000;    // reuse a healthy probe result for 5s before re-probing
const _W_BACKOFF_MS   = 30_000;
const _W_FAIL_LIMIT   = 5;

// Single probe execution. Writes result to _wProbeOk/_wProbeTs and clears
// _wProbePromise on completion. Stored in _wProbePromise so concurrent
// workers can await it without launching duplicate HTTP requests.
async function _doWriteProbe(prevOk) {
  try {
    // Use the RESOLVER, not getOllamaUrl().
    //
    // This probe decides whether the whole write path runs, and it was asking
    // whichever host ollama_url points at. GAME MODE points that at Mint, which
    // carries only the chat model - so the probe found no embedding model, set
    // _wProbeOk = false, and every single write returned { unavailable: true }.
    // 74,000 events sat unembedded while a direct embed() succeeded, because
    // embed() goes through _resolveEmbedTarget and this did not.
    const { url: probeUrl } = await _resolveEmbedTarget();
    const res = await fetch(`${probeUrl}/api/tags`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      _wProbeOk = false;
    } else {
      const data = await res.json();
      _wProbeOk = data.models?.some(m => m.name.startsWith(EMBED_MODEL)) ?? false;
    }
  } catch {
    _wProbeOk = false;
  }
  _wProbeTs = Date.now();
  _wProbePromise = null;
  if (!_wProbeOk && prevOk !== false) {
    console.warn('[PAN Embeddings] write-path: Ollama probe failed — skipping writes until it recovers');
  } else if (_wProbeOk && prevOk === false) {
    console.log('[PAN Embeddings] write-path: Ollama recovered — resuming writes');
    _wConsecFails = 0;
  }
  return _wProbeOk;
}

// Detailed write-path embed. Returns exactly one of:
//   { vec }                success
//   { unavailable: true }  Ollama unreachable/erroring. Do NOT sentinel the row;
//                          it is retried later.
//   { hard: true, reason } this ROW can never embed (context overflow at every
//                          rung of the ladder). DO sentinel it so it leaves the
//                          queue for good.
//
// WHY (2026-09-06): the backfill had embedded ZERO rows since 2026-05-28. The
// oldest unembedded event was a 1.7 MB UserPromptSubmit, a pasted
// log. Its 8,000-char slice overflowed the 4,096-token context; Ollama returned
// 500; embedForWrite mapped that to null -- the SAME signal as "Ollama is down"
// -- so the worker backed off, refetched the same 20 rows at the head of
// ORDER BY id ASC, and failed identically. Every night, for 14 weeks, while
// `running: true` looked like progress. 5 rows over 500 KB and 251 over 8 KB
// sat queued behind that one row.
//
// The ladder tries smaller slices first: the opening of a giant paste is
// usually the human part and worth keeping. Only when even 800 chars overflow
// do we give up on the row.
const _WRITE_SLICE_LADDER = [8000, 2400, 800];

async function embedForWriteDetailed(text) {
  const now = Date.now();
  if (now < _wBackoffUntil) return { unavailable: true };

  // Shared probe: if a probe is already in-flight, all concurrent callers await
  // the same promise instead of each independently seeing stale _wProbeOk=false
  // and racing _wConsecFails to the backoff limit.
  if (!_wProbePromise) {
    const cacheExpired = now - _wProbeTs > _W_PROBE_TTL_MS;
    if (_wProbeOk === null || !_wProbeOk || cacheExpired) {
      _wProbePromise = _doWriteProbe(_wProbeOk);
    }
  }
  if (_wProbePromise) await _wProbePromise;

  if (!_wProbeOk) {
    _wConsecFails++;
    if (_wConsecFails >= _W_FAIL_LIMIT) {
      _wBackoffUntil = Date.now() + _W_BACKOFF_MS;
      console.warn(`[PAN Embeddings] write-path: ${_W_FAIL_LIMIT} consecutive failures — backing off 30s`);
      _wConsecFails = 0;
    }
    return { unavailable: true };
  }

  let lastOverflow = null;
  for (const maxChars of _WRITE_SLICE_LADDER) {
    // A smaller rung that would send the identical text cannot help.
    if (lastOverflow && text.length <= maxChars) continue;
    try {
      const vec = await embedOllama(text, 30000, maxChars);
      _wConsecFails = 0;
      return { vec };
    } catch (err) {
      if (err.contextOverflow || (err.status >= 400 && err.status < 500)) {
        // Semantic rejection of THIS input. Not a connectivity problem: leave
        // the probe/backoff counters alone and try a smaller slice.
        lastOverflow = err;
        continue;
      }
      // Timeout, ECONNREFUSED, or a 5xx without a context message: Ollama is
      // unavailable. Preserve the original backoff behaviour exactly.
      console.error('[PAN Embeddings] write-path embed failed:', err.message);
      _wProbeOk = false;
      _wProbeTs = Date.now();
      _wConsecFails++;
      if (_wConsecFails >= _W_FAIL_LIMIT) {
        _wBackoffUntil = Date.now() + _W_BACKOFF_MS;
        console.warn(`[PAN Embeddings] write-path: ${_W_FAIL_LIMIT} consecutive failures — backing off 30s`);
        _wConsecFails = 0;
      }
      return { unavailable: true };
    }
  }
  return { hard: true, reason: lastOverflow?.message || 'context overflow at every ladder rung' };
}

// Back-compat wrapper. Callers that only know vec|null keep working; a hard
// per-row failure reaches them as null (skipped now, sentinelled later by the
// backfill, which uses the detailed form).
async function embedForWrite(text) {
  const r = await embedForWriteDetailed(text);
  return r.vec ?? null;
}


// Many texts in one call (Ollama /api/embed), for talk threads (talk-threads.js): a long talk's
// lines read in the background, or a bench talk fed in at once. The real model only: null when it
// is not there or too slow. Vectors come back normalised; cosine reads them the same either way.
async function embedBatch(texts, timeoutMs = 20000) {
  const list = (texts || []).map((t) => String(t || '').slice(0, 2000));
  if (!list.length) return [];
  try {
    const { url, model } = await _resolveEmbedTarget();
    const res = await fetch(`${url}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: list, keep_alive: -1 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.embeddings) && data.embeddings.length === list.length ? data.embeddings : null;
  } catch { return null; }
}

export { embedBatch, embed, embedQuery, embedForWrite, embedForWriteDetailed, cosineSimilarity, toBlob, fromBlob, resetOllamaStatus, EMBED_DIM, EMBED_MODEL };

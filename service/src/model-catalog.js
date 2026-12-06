// The smart model catalog (board 1274, the owner Dec 6): one list to search for the smart model,
// with as many models as ΠAN can use, kept fresh by a daily pull on the hub.
//
// Where the rows come from:
//   - the person's own sign ins and big models at home: smart-model-pick.js smartModelChoices()
//     (Claude, Codex for ChatGPT, Antigravity for Gemini, Ollama models of 12 GB or more);
//   - every text model on OpenRouter (GET https://openrouter.ai/api/v1/models, public, no key);
//   - the models OpenRouter runs on Cerebras's and Groq's own chips (the same list with
//     ?providers=Cerebras and ?providers=Groq). Picking one asks OpenRouter to send the question
//     to that chip first (llm.js, model id 'openrouter:<slug>@cerebras'). Neither company has a
//     sign in button, only keys to paste, and people never handle keys (the owner's rule), so
//     they come through the OpenRouter connect. Grok (xAI's model) is an ordinary OpenRouter row.
// Each row carries ΠAN's own numbers when we have them (cloud-bench-reference.json for OpenRouter
// rows, bench-reference.json for sign ins, through smart-model-pick.js) and says so plainly when
// we have none.
//
// The OpenRouter part is kept in <data>/model-catalog.json and pulled again once a day (checked
// every hour, the first check a couple of minutes after the hub starts). A failed pull keeps the
// last good list. Nothing of the person's goes anywhere: the pull is a plain public list.

import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs';
import { join } from 'path';
import { getDataDir } from './platform.js';

export const OPENROUTER_MODELS = 'https://openrouter.ai/api/v1/models';
export const DAY_MS = 24 * 60 * 60_000;
// Fast chips OpenRouter can send a model to. Slug: what llm.js puts in provider.order.
export const CHIPS = [
  { provider: 'Cerebras', slug: 'cerebras', source: 'cerebras' },
  { provider: 'Groq', slug: 'groq', source: 'groq' },
];

const file = () => join(getDataDir(), 'model-catalog.json');

let _bench;
function cloudBench() {
  if (_bench !== undefined) return _bench;
  try { _bench = JSON.parse(readFileSync(new URL('./cloud-bench-reference.json', import.meta.url), 'utf8')); } catch { _bench = null; }
  return _bench;
}

/** ΠAN's own numbers for an OpenRouter model slug (any @chip taken off), or null. */
export function benchFor(slug, ref = cloudBench()) {
  const m = ref?.models?.[String(slug || '').replace(/@[\w-]+$/, '')];
  return m ? { right_pct: m.right_pct, first_s: m.first_s, whole_s: m.whole_s, on: m.on, of: ref.bench_short } : null;
}

// Per million tokens, from OpenRouter's per token prices (strings). Null when unknown or negative
// (OpenRouter marks router models with -1).
function perMillion(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1000) / 1000 : null;
}

const talks = (m) => {
  const out = m?.architecture?.output_modalities;
  if (Array.isArray(out)) return out.includes('text');
  const mod = String(m?.architecture?.modality || '');
  return !mod || /->.*text/.test(mod);
};

/** Pure: OpenRouter's list (and the chip lists) as catalog rows. */
export function openRouterRows(list, chips = {}) {
  const rows = [];
  const byId = new Map();
  for (const m of list || []) {
    if (!m?.id || !talks(m)) continue;
    const row = {
      id: `openrouter:${m.id}`,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      source: 'openrouter',
      maker: String(m.id).split('/')[0],
      price_in: perMillion(m.pricing?.prompt),
      price_out: perMillion(m.pricing?.completion),
      context: Number(m.context_length) || null,
      bench: benchFor(m.id),
    };
    rows.push(row);
    byId.set(m.id, row);
  }
  for (const chip of CHIPS) {
    for (const id of chips[chip.source] || []) {
      const base = byId.get(id);
      if (!base) continue;
      // The chip's own price can differ from OpenRouter's usual one, and the list does not say it.
      rows.push({ ...base, id: `${base.id}@${chip.slug}`, name: `${base.name} on ${chip.provider}`, source: chip.source,
        price_in: null, price_out: null, bench: null, chip: chip.provider });
    }
  }
  return rows;
}

async function getJson(url, fetchImpl) {
  const r = await fetchImpl(url, { headers: { 'X-Title': 'PAN' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

/**
 * Pulls OpenRouter's list and the two chip lists. A chip list that comes back as long as the whole
 * list means the filter was not applied: it is ignored rather than marking every model.
 */
export async function pullOpenRouter({ fetchImpl = fetch } = {}) {
  const all = (await getJson(OPENROUTER_MODELS, fetchImpl))?.data || [];
  if (!all.length) throw new Error('OpenRouter sent an empty list');
  const chips = {};
  for (const chip of CHIPS) {
    try {
      const got = (await getJson(`${OPENROUTER_MODELS}?providers=${encodeURIComponent(chip.provider)}`, fetchImpl))?.data || [];
      chips[chip.source] = got.length && got.length < all.length * 0.8 ? got.map((m) => m.id) : [];
    } catch { chips[chip.source] = []; }
  }
  return { rows: openRouterRows(all, chips), counts: { openrouter: all.length, ...Object.fromEntries(Object.entries(chips).map(([k, v]) => [k, v.length])) } };
}

/** The kept OpenRouter rows and when they were pulled: { at, rows, counts } or null. */
export function keptCatalog(path = file()) {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

let pulling = null;
/** Pulls now and keeps the result. A failure keeps the last good list. Returns { ok, at, counts } or { ok: false, error }. */
export function refreshCatalog({ fetchImpl = fetch, path = file(), now = Date.now } = {}) {
  if (pulling) return pulling;
  pulling = (async () => {
    try {
      const { rows, counts } = await pullOpenRouter({ fetchImpl });
      const at = now();
      const tmp = `${path}.new`;
      writeFileSync(tmp, JSON.stringify({ at, counts, rows }));
      renameSync(tmp, path);
      console.log(`[model-catalog] pulled ${rows.length} rows (OpenRouter ${counts.openrouter}, Cerebras ${counts.cerebras}, Groq ${counts.groq})`);
      return { ok: true, at, counts };
    } catch (e) {
      console.log(`[model-catalog] pull failed, the last list stays: ${e.message}`);
      return { ok: false, error: e.message };
    } finally { pulling = null; }
  })();
  return pulling;
}

/** Pure: whether the kept list is due for its daily pull. */
export function due(kept, now = Date.now()) {
  return !kept?.at || now - kept.at >= DAY_MS - 60 * 60_000;
}

const SOURCE_ORDER = { terminal: 0, local: 1, openrouter: 2, cerebras: 3, groq: 3 };

/**
 * Pure: the rows that match a search, best first. Every word of `q` must be in the row's name, id,
 * maker or source (any case). Ready rows first, then the ones with our numbers (most right first),
 * then the rest by source and name.
 */
export function searchCatalog(rows, q = '', { limit = 500 } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (r) => `${r.name} ${r.id} ${r.maker || ''} ${r.source} ${r.chip || ''}`.toLowerCase();
  const hit = (words.length ? rows.filter((r) => words.every((w) => hay(r).includes(w))) : [...rows]).map((r, i) => ({ ...r, _i: i }));
  // Groups: the person's own (sign ins, models at home), then cloud rows we have numbers for, then the rest.
  const group = (r) => ((SOURCE_ORDER[r.source] ?? 9) < 2 ? 0 : r.bench ? 1 : 2);
  const score = (r) => r.bench?.right_pct ?? -1;
  hit.sort((a, b) => (Number(!!b.ready) - Number(!!a.ready))
    || (group(a) - group(b))
    // The person's own keep the order smartModelChoices gives them (Sonnet, the default, first).
    || (group(a) === 0 ? (SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9) || (a._i ?? 0) - (b._i ?? 0) : 0)
    || (score(b) - score(a))
    || ((SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9))
    || String(a.name).localeCompare(String(b.name)));
  return hit.slice(0, Math.max(1, Number(limit) || 500)).map(({ _i, ...r }) => r);
}

/**
 * Pure: the whole catalog: the person's own choices (as smartModelChoices gives them) and the
 * kept OpenRouter rows. An OpenRouter row is ready only when this hub holds an OpenRouter
 * connection; else it says what it needs. A choice already in the person's list wins over the
 * same id from OpenRouter.
 */
export function mergeCatalog(choices = [], kept = null, { connected = false } = {}) {
  const own = (choices || []).map((c) => ({
    id: c.id, name: c.name, source: c.kind === 'openrouter' ? 'openrouter' : (c.kind || 'terminal'), maker: null,
    price_in: null, price_out: null, context: null, note: c.note || '', ready: true,
    bench: c.kind === 'openrouter' ? benchFor(String(c.id).replace(/^openrouter:/, '')) : null,
    bench_text: c.bench || '',
  }));
  const have = new Set(own.map((r) => r.id));
  const cloud = (kept?.rows || []).filter((r) => !have.has(r.id)).map((r) => ({
    ...r, ready: !!connected, needs: connected ? undefined : 'openrouter',
    note: r.chip ? `Through your OpenRouter account, run on ${r.chip}'s fast chips. Paid per question.` : 'Through your OpenRouter account. Paid per question.',
  }));
  for (const r of [...own, ...cloud]) {
    if (!r.bench && !r.bench_text) r.bench_text = 'Not tested by ΠAN yet.';
    else if (r.bench && !r.bench_text) r.bench_text = `Our test: ${r.bench.right_pct}% right, about ${r.bench.whole_s} s an answer.`;
  }
  return [...own, ...cloud];
}

/** The whole catalog for this hub, with when the OpenRouter part was last pulled. */
export async function catalog({ q = '', limit = 500 } = {}) {
  const { smartModelChoices, smartModel } = await import('./smart-model-pick.js');
  let connected = false;
  try { connected = (await import('./openrouter-connect.js')).openRouterConnected(); } catch {}
  const kept = keptCatalog();
  const rows = mergeCatalog(await smartModelChoices(), kept, { connected });
  const found = searchCatalog(rows, q, { limit });
  return { ok: true, current: smartModel(), pulled_at: kept?.at || null, counts: kept?.counts || null, openrouter_connected: connected,
    total: rows.length, shown: found.length, rows: found };
}

/** Whether `id` is an OpenRouter row in the kept list (any chip). For setSmartModel. */
export function inCatalog(id, kept = keptCatalog()) {
  return !!kept?.rows?.some((r) => r.id === id);
}

// The daily pull. Not on the test hub of a bench run, and not in unit tests.
let timer = null;
export function startCatalogJob({ firstMs = 120_000, everyMs = 60 * 60_000 } = {}) {
  if (timer || process.env.VITEST || process.env.PAN_NO_CATALOG_PULL) return;
  const check = () => { if (due(keptCatalog())) refreshCatalog().catch(() => {}); };
  timer = setTimeout(function tick() { check(); timer = setTimeout(tick, everyMs); timer.unref?.(); }, firstMs);
  timer.unref?.();
}

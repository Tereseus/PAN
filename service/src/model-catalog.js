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
// Models the hub itself can run (Dec 6: the owner typed "Qwen" into a free text field and got
// nothing to pick): the ones already on the hub (Ollama's own list) and every model in Ollama's
// library, read from ollama.com/library once a day with the OpenRouter list. Each says how big it
// is (an estimate from its size tag until the download starts) and whether the hub has the memory
// and disk for it; tapping one downloads it (model-pull.js). Only one of 12 GB or more can be the
// smart model; a smaller one is added for the hub's own jobs.
//
// The OpenRouter part is kept in <data>/model-catalog.json and pulled again once a day (checked
// every hour, the first check a couple of minutes after the hub starts). A failed pull keeps the
// last good list. Nothing of the person's goes anywhere: the pull is a plain public list.

import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs';
import os from 'os';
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

export const OLLAMA_LIBRARY = 'https://ollama.com/library';
// About how many bytes a model takes per billion parameters as Ollama's default tags ship it (4 bit):
// qwen3:8b 5.2 GB, qwen3:14b 9.3 GB, qwen3:30b 19 GB. An estimate until the download says.
const BYTES_PER_B = 0.65e9;
// The smallest model that can be the smart model (smart-model-pick.js MIN_LOCAL_BYTES).
export const SMART_MIN_BYTES = 12e9;

/**
 * Pure: Ollama's library page as [{ name, about, caps, sizes }]. The page lists each model as an
 * <li> with a link to /library/<name>, a description paragraph, and two kinds of chips: what the
 * model can do (tools, thinking, vision, embedding, cloud) and its sizes (0.6b, 8b, 8x7b, e2b).
 * The two kinds are told apart by how the page draws them (their class), not by their words.
 */
export function parseOllamaLibrary(html) {
  const out = [];
  const seen = new Set();
  for (const part of String(html || '').split(/<li\b/i).slice(1)) {
    const m = part.match(/href="\/library\/([a-z0-9][a-z0-9._-]*)"/i);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const about = (part.match(/<p[^>]*>\s*([^<]{3,500}?)\s*<\/p>/) || [])[1] || '';
    const chips = [...part.matchAll(/<span[^>]*class="([^"]*)"[^>]*>\s*([^<]{1,40}?)\s*<\/span>/g)].map((x) => ({ cls: x[1], text: x[2].trim() }));
    const sizes = chips.filter((c) => /ddf4ff/i.test(c.cls)).map((c) => c.text.toLowerCase());
    const caps = chips.filter((c) => /indigo/i.test(c.cls)).map((c) => c.text.toLowerCase());
    out.push({ name: m[1], about: about.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim(), caps, sizes });
  }
  return out;
}

/** Pure: about how many bytes a size tag downloads (8b, 0.6b, 135m, 8x7b), or null (e2b and the like). */
export function sizeBytes(tag) {
  const m = String(tag || '').toLowerCase().match(/^(?:(\d+)x)?(\d+(?:\.\d+)?)([bm])$/);
  if (!m) return null;
  const b = Number(m[2]) * (m[3] === 'm' ? 0.001 : 1) * (m[1] ? Number(m[1]) : 1);
  return Math.round(b * BYTES_PER_B);
}

const gbText = (n) => (n >= 10e9 ? (n / 1e9).toFixed(0) : (n / 1e9).toFixed(1));

/**
 * Pure: whether a model of `bytes` fits this hub, in plain words. fit: 'fits', 'slow' (it runs, but
 * slowly: much over half the memory leaves the rest of ΠAN no room), 'too_big' (not enough memory),
 * 'no_disk' (not enough free disk) or 'unknown' (no size yet).
 */
export function fitFor(bytes, { totalMem = os.totalmem(), freeDisk = Infinity } = {}) {
  if (!bytes) return { fit: 'unknown', line: 'Its size shows when the download starts.' };
  const need = gbText(bytes);
  if (bytes * 1.1 > freeDisk) return { fit: 'no_disk', line: `Not enough room on your hub: it needs about ${need} GB and the disk has ${gbText(freeDisk)} GB free.` };
  if (bytes > totalMem * 0.85) return { fit: 'too_big', line: `Not enough memory on your hub: it needs about ${need} GB and the hub has ${gbText(totalMem)} GB.` };
  if (bytes > totalMem * 0.6) return { fit: 'slow', line: `About ${need} GB. It fits, but your hub will run it slowly.` };
  return { fit: 'fits', line: `About ${need} GB. Fits your hub.` };
}

/**
 * Pure: the hub's own rows. installed: [{ name, size }] from Ollama's /api/tags (talkers only);
 * library: parseOllamaLibrary's list. A model already on the hub shows once, as on the hub; every
 * other library size is a download. Embedding and cloud-only library models are left out: they
 * cannot answer on the hub.
 */
export function hubRows(installed = [], library = [], hw = {}) {
  const rows = [];
  const have = new Set();
  for (const m of installed || []) {
    if (!m?.name) continue;
    const name = String(m.name).replace(/:latest$/, '');
    have.add(name); have.add(String(m.name));
    const bytes = Number(m.size) || null;
    const f = fitFor(bytes, { ...hw, freeDisk: Infinity });
    const smart = bytes >= SMART_MIN_BYTES;
    rows.push({ id: `ollama:${m.name}`, name, source: 'hub', maker: null, price_in: null, price_out: null, context: null,
      size_bytes: bytes, fit: f.fit, fit_line: f.line, can_smart: smart,
      ready: smart && f.fit !== 'too_big', needs: smart ? (f.fit === 'too_big' ? 'memory' : undefined) : 'small',
      note: smart ? 'On your hub. Nothing leaves your home.' : 'On your hub for its own jobs. The smart model needs one of 12 GB or more.' });
  }
  for (const e of library || []) {
    if (!e?.name || e.caps?.includes('embedding') || e.caps?.includes('cloud')) continue;
    for (const size of e.sizes?.length ? e.sizes : ['latest']) {
      const tag = `${e.name}:${size}`;
      if (have.has(tag) || (size === 'latest' && have.has(e.name))) continue;
      const bytes = sizeBytes(size);
      const f = fitFor(bytes, hw);
      const smart = bytes != null && bytes >= SMART_MIN_BYTES;
      const blocked = f.fit === 'too_big' || f.fit === 'no_disk';
      rows.push({ id: `pull:${tag}`, name: tag, source: 'download', maker: e.name, price_in: null, price_out: null, context: null,
        size_bytes: bytes, fit: f.fit, fit_line: f.line, can_smart: smart, pull_name: tag, about: e.about,
        ready: false, needs: blocked ? (f.fit === 'no_disk' ? 'disk' : 'memory') : 'download',
        note: blocked ? '' : smart ? 'Download it to your hub, then it can be your smart model. Nothing leaves your home.'
          : 'Download it to your hub for its own jobs. Too small to be the smart model.' });
    }
  }
  return rows;
}

/** Pulls and reads Ollama's library page. */
export async function pullOllamaLibrary({ fetchImpl = fetch } = {}) {
  const r = await fetchImpl(OLLAMA_LIBRARY, { headers: { 'User-Agent': 'PAN' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${OLLAMA_LIBRARY} answered ${r.status}`);
  const list = parseOllamaLibrary(await r.text());
  if (list.length < 20) throw new Error(`Ollama's library page had only ${list.length} models`);
  return list;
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
      // Ollama's library on its own: when that page fails, the last library list stays.
      let ollama = keptCatalog(path)?.ollama || null;
      try { ollama = await pullOllamaLibrary({ fetchImpl }); } catch (e) { console.log(`[model-catalog] Ollama library not read, the last list stays: ${e.message}`); }
      counts.ollama = ollama?.length || 0;
      const at = now();
      const tmp = `${path}.new`;
      writeFileSync(tmp, JSON.stringify({ at, counts, rows, ollama }));
      renameSync(tmp, path);
      console.log(`[model-catalog] pulled ${rows.length} rows (OpenRouter ${counts.openrouter}, Cerebras ${counts.cerebras}, Groq ${counts.groq}) and ${counts.ollama} Ollama library models`);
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
  return !kept?.at || !kept.ollama || now - kept.at >= DAY_MS - 60 * 60_000;
}

/** Pure: whether two words are at most one letter apart (one changed, added or left out). */
export function oneOff(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const SOURCE_ORDER = { terminal: 0, local: 1, hub: 1, openrouter: 2, cerebras: 3, groq: 3, download: 4 };

/**
 * Pure: the rows that match a search, best first. Every word of `q` must be in the row's name, id,
 * maker or source (any case). Ready rows first, then the ones with our numbers (most right first),
 * then the rest by source and name.
 */
export function searchCatalog(rows, q = '', { limit = 500, perSource = 0 } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (r) => `${r.name} ${r.id} ${r.maker || ''} ${r.source} ${r.chip || ''}`.toLowerCase();
  let found = words.length ? rows.filter((r) => words.every((w) => hay(r).includes(w))) : [...rows];
  // Nothing found: a word one letter off the start of a name still finds it (the owner typed
  // "Quen" for Qwen, Dec 6, and got nothing). Only words of 4 letters or more.
  if (words.length && !found.length) {
    const near = (w, r) => hay(r).includes(w) || (w.length >= 4 && hay(r).split(/[^\p{L}\p{N}]+/u)
      .some((t) => t.length >= w.length - 1 && [w.length - 1, w.length, w.length + 1].some((n) => oneOff(w, t.slice(0, n)))));
    found = rows.filter((r) => words.every((w) => near(w, r)));
  }
  const hit = found.map((r, i) => ({ ...r, _i: i }));
  // Groups: the person's own (sign ins, models at home), then cloud rows we have numbers for, then the rest.
  const group = (r) => ((SOURCE_ORDER[r.source] ?? 9) < 2 ? 0 : r.bench ? 1 : 2);
  const score = (r) => r.bench?.right_pct ?? -1;
  hit.sort((a, b) => (Number(!!b.ready) - Number(!!a.ready))
    || (group(a) - group(b))
    // The person's own keep the order smartModelChoices gives them (Sonnet, the default, first).
    || (group(a) === 0 ? (SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9) || (a._i ?? 0) - (b._i ?? 0) : 0)
    || (score(b) - score(a))
    || ((SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9))
    // Downloads keep the library page's own order (its most pulled first, each model's sizes small to big).
    || (a.source === 'download' && b.source === 'download' ? (a._i ?? 0) - (b._i ?? 0) : 0)
    || String(a.name).localeCompare(String(b.name)));
  // perSource: at most that many of each source, so a search that matches 40 OpenRouter models
  // still shows the ones the hub can download (the owner typed "Qwen", Dec 6).
  const per = Math.max(0, Number(perSource) || 0);
  const count = {};
  const kept = per ? hit.filter((r) => (count[r.source] = (count[r.source] || 0) + 1) <= per) : hit;
  return kept.slice(0, Math.max(1, Number(limit) || 500)).map(({ _i, ...r }) => r);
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
export async function catalog({ q = '', limit = 500, perSource = 0, own = false } = {}) {
  const { smartModelChoices, smartModel, smartModelAdds, hubTalkers } = await import('./smart-model-pick.js');
  let connected = false;
  try { connected = (await import('./openrouter-connect.js')).openRouterConnected(); } catch {}
  const kept = keptCatalog();
  // The hub's own models come from hubRows, every size, with whether each fits.
  const choices = (await smartModelChoices()).filter((c) => c.kind !== 'local');
  let freeDisk = Infinity;
  try { freeDisk = (await import('./model-pull.js')).freeDiskBytes(); } catch {}
  const hw = { totalMem: os.totalmem(), freeDisk };
  const rows = [
    ...mergeCatalog(choices, kept, { connected }),
    // Sign ins this hub does not have yet, with what to do (smart-model-pick.js smartModelAdds).
    ...(await smartModelAdds()).filter((a) => a.id !== 'local' && a.id !== 'openrouter').map((a) => ({ id: `add:${a.id}`, name: a.name,
      source: 'terminal', maker: null, price_in: null, price_out: null, context: null, ready: false, needs: 'signin', note: a.how, bench_text: '' })),
    ...hubRows(await hubTalkers(), kept?.ollama || [], hw),
  ];
  for (const r of rows) {
    if (r.bench_text != null && r.bench_text !== '') continue;
    r.bench_text = r.source === 'download' || r.needs === 'signin' ? '' : r.bench ? `Our test: ${r.bench.right_pct}% right, about ${r.bench.whole_s} s an answer.` : 'Not tested by ΠAN yet.';
  }
  const current = smartModel();
  // own: what is already his (sign ins, the hub's models) and the pick, for the page before any search.
  const pool = own ? rows.filter((r) => ['terminal', 'local', 'hub'].includes(r.source) || r.id === current) : rows;
  const found = searchCatalog(pool, q, { limit, perSource });
  return { ok: true, current, pulled_at: kept?.at || null, counts: kept?.counts || null, openrouter_connected: connected,
    hub_memory: hw.totalMem, total: rows.length, shown: found.length, rows: found };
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

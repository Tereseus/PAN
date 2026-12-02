// Deciding by meaning, not by words (Dec 2, the owner: no word lists; it has to work in any language
// and in slang). Shared by the checks that ask "what kind of line is this": the project check
// (project-labels.json, projects.js) and the serious-line check (stakes-labels.json, stakes.js).
//
// A labelled set is a JSON file { lines: { <lang>: { <class>: ["line", ...] } } }, embedded once by
// the hub's embedder and cached on disk beside the database, keyed by embedder and text: a line
// added to the file is embedded on its own, nothing else again.
//
// lineVector(text): the turn's own line embedded once, kept for a minute, so two checks on the same
// line cost one embedding (about 50 to 160 ms on the hub).

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { embedQuery, embedBatch, EMBED_MODEL } from './memory/embeddings.js';
import { getDataDir } from './platform.js';

const LINE_TTL_MS = 60_000;
const LINE_MAX = 32;
const _lines = new Map();   // text -> { at, p: Promise<number[] | null> }

/** The line's embedding as a plain array, or null (embedder down or slow). Shared for a minute. */
export function lineVector(text, timeoutMs = 1200) {
  const k = String(text || '').trim();
  if (!k) return Promise.resolve(null);
  const now = Date.now();
  const hit = _lines.get(k);
  if (hit && now - hit.at < LINE_TTL_MS) return hit.p;
  const p = embedQuery(k, timeoutMs).then((v) => (v ? Array.from(v) : null)).catch(() => null);
  _lines.set(k, { at: now, p });
  if (_lines.size > LINE_MAX) _lines.delete(_lines.keys().next().value);
  // A failed embedding is not kept: the next turn tries again.
  p.then((v) => { if (!v && _lines.get(k)?.p === p) _lines.delete(k); });
  return p;
}

/**
 * A labelled set from one file or several. classOf maps the files' class names to the check's (a
 * name not in it is skipped). refs() is [{ v, cls }] once prepared, else null; prepare() embeds what
 * is missing and never throws. The vectors are kept as raw floats (`<name>-vectors.bin`, with the
 * lines in `<name>-vectors.json`): about 6,000 lines would be over 100 MB as JSON numbers.
 */
export function labelSet(name, files, classOf) {
  let refs = null, work = null;
  const lines = () => {
    const out = [];
    for (const file of [].concat(files)) {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      for (const byClass of Object.values(j.lines || {})) for (const [c, ls] of Object.entries(byClass)) for (const t of ls) if (classOf[c]) out.push({ t, cls: classOf[c] });
    }
    return out;
  };
  const prepare = () => {
    if (refs) return Promise.resolve(true);
    if (work) return work;
    work = (async () => {
      const ls = lines();
      const cache = readVectors(name);
      const need = [...new Set(ls.map((x) => x.t).filter((t) => !cache.has(t)))];
      for (let i = 0; i < need.length; i += 32) {
        const vs = await embedBatch(need.slice(i, i + 32), 60_000);
        if (!vs) throw new Error('embedder not reachable');
        vs.forEach((v, j) => { cache.set(need[i + j], Float32Array.from(v)); });
        // Kept as it goes: a restart halfway through starts from here, not from nothing.
        if ((i / 32) % 20 === 19) writeVectors(name, cache, ls);
      }
      if (need.length) writeVectors(name, cache, ls);
      refs = ls.map((x) => ({ v: cache.get(x.t), cls: x.cls })).filter((x) => x.v);
      console.log(`[meaning] ${name}: ${refs.length} labelled lines ready (${need.length} embedded now)`);
      return true;
    })().catch((e) => { console.warn(`[meaning] ${name}:`, e.message); return false; }).finally(() => { work = null; });
    return work;
  };
  return { prepare, refs: () => refs, lines };
}

export function readVectors(name) {
  const cache = new Map();
  try {
    const idx = join(getDataDir(), `${name}-vectors.json`), bin = join(getDataDir(), `${name}-vectors.bin`);
    if (!existsSync(idx)) return cache;
    const c = JSON.parse(readFileSync(idx, 'utf8'));
    if (c.model !== EMBED_MODEL) return cache;
    if (Array.isArray(c.texts) && c.dim && existsSync(bin)) {
      const b = readFileSync(bin);
      const all = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
      c.texts.forEach((t, i) => { if ((i + 1) * c.dim <= all.length) cache.set(t, all.slice(i * c.dim, (i + 1) * c.dim)); });
    } else if (c.v) {
      // The first form (Dec 2 morning): numbers in the JSON.
      for (const [t, v] of Object.entries(c.v)) cache.set(t, Float32Array.from(v));
    }
  } catch {}
  return cache;
}

// Only the lines still in the files are kept, so a line taken out does not stay on disk.
export function writeVectors(name, cache, ls) {
  const keep = [...new Set(ls.map((x) => x.t))].filter((t) => cache.has(t));
  if (!keep.length) return;
  const dim = cache.get(keep[0]).length;
  const all = new Float32Array(keep.length * dim);
  keep.forEach((t, i) => all.set(cache.get(t), i * dim));
  writeFileSync(join(getDataDir(), `${name}-vectors.bin`), Buffer.from(all.buffer));
  writeFileSync(join(getDataDir(), `${name}-vectors.json`), JSON.stringify({ model: EMBED_MODEL, dim, texts: keep }));
}

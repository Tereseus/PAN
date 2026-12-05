// His Claude memory for the smart model (the owner, Dec 5 2026: the smart model should know what his
// Claude knows, kept in sync). On his phone the smart model is his own
// Claude, but called with nothing of his set-up (llm.js sdkPlainOptions, a privacy fix of Nov 24), so
// asked about War of Eternity it guessed his folder was "on the ProDesk": it did not know his
// computers or his projects, which his Claude on the G16 knows from its memory folder.
//
// The G16's Claude memory folder reaches the hub by Syncthing (folder "claude-memory", receive only
// on the hub) into <data>/owner-memory: MEMORY.md, the index, and one file per memory with a name and
// a description in its front matter. Like Claude's own memory, a turn gets the general part (the
// index) and the few memory files closest in meaning to his line (the hub embedder, the same as the
// other meaning checks), never the whole folder.
//
// Only for his own turns on a hub whose scrub level is 'off' (his own Claude): smart-context.js
// decides that, this file only reads. Nothing here decides by words.

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { getDataDir } from './platform.js';
import { embedBatch, cosineSimilarity } from './memory/embeddings.js';
import { lineVector, readVectors, writeVectors } from './meaning-gate.js';

export const OWNER_MEMORY_LIMITS = { index: 11_000, file: 1_500, files: 3, linked: 2, linkedFile: 700 };
const LOOK_MS = 60_000;      // how often the folder is looked at again for changes

/** The synced folder: the data folder's, or prod's when this is the dev server (data-dev). */
export function ownerMemoryDir() {
  const here = join(getDataDir(), 'owner-memory');
  if (existsSync(here)) return here;
  const prod = join(dirname(getDataDir()), 'data', 'owner-memory');
  return existsSync(prod) ? prod : here;
}

/** Pure: a memory file's front matter name and description, and the body after it. */
export function parseMemoryFile(text) {
  const t = String(text || '').replace(/^﻿/, '');
  const m = t.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const head = m ? m[1] : '';
  const field = (k) => {
    const f = head.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'));
    return f ? f[1].trim().replace(/^["']|["']$/g, '').replace(/\\"/g, '"') : '';
  };
  return { name: field('name'), description: field('description'), body: (m ? t.slice(m[0].length) : t).trim() };
}

/** Pure: the index as plain text: markdown links become their words, so the model reads names, not file paths. */
export function indexText(md, limit = OWNER_MEMORY_LIMITS.index) {
  const t = String(md || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/[ \t]+/g, ' ').trim();
  return t.length > limit ? t.slice(0, limit - 1).trimEnd() + '…' : t;
}

/** Pure: the k files closest to the line's vector, best first. files: [{ v, ... }]. */
export function closestFiles(lineVec, files, k = OWNER_MEMORY_LIMITS.files, cos = cosineSimilarity) {
  if (!lineVec || !files?.length) return [];
  return files.filter((f) => f.v).map((f) => ({ f, s: cos(lineVec, f.v) })).sort((a, b) => b.s - a.s).slice(0, k);
}

/** Pure: the key a note is known by in a [[link]]: lower case, '-' and ' ' as '_', no '.md'. */
export const linkKey = (s) => String(s || '').trim().toLowerCase().replace(/\.md$/, '').replace(/[-\s]+/g, '_');

/** Pure: the notes' [[links]] in a body, as link keys, in order, once each. */
export function linksIn(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
    const k = linkKey(m[1]);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * Pure (board 1229, the light graph): the notes the picked notes link to, not picked already, closest
 * to his line first. A link names a note by its file name (with or without the type in front) or its
 * front matter name. files: [{ file, name, body, v }]; near: closestFiles' result.
 */
export function linkedFiles(lineVec, near, files, k = OWNER_MEMORY_LIMITS.linked, cos = cosineSimilarity) {
  if (!near?.length || !files?.length || k <= 0) return [];
  const byKey = new Map();
  for (const f of files) {
    const stem = linkKey(f.file);
    for (const key of [stem, stem.replace(/^(project|reference|feedback|user)_/, ''), linkKey(f.name)]) {
      if (key && !byKey.has(key)) byKey.set(key, f);
    }
  }
  const taken = new Set(near.map(({ f }) => f));
  const found = [];
  for (const { f } of near) {
    for (const key of linksIn(f.body)) {
      const g = byKey.get(key);
      if (g && !taken.has(g)) { taken.add(g); found.push(g); }
    }
  }
  return found.map((f) => ({ f, s: lineVec && f.v ? cos(lineVec, f.v) : 0 })).sort((a, b) => b.s - a.s).slice(0, k);
}

let _state = { at: 0, sig: '', index: '', files: [] };   // files: [{ file, name, description, body, key, v }]
let _work = null;

function look() {
  const dir = ownerMemoryDir();
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md'); } catch { return null; }
  const stamp = (n) => { try { const s = statSync(join(dir, n)); return `${n}:${s.size}:${s.mtimeMs}`; } catch { return n; } };
  return { dir, names, sig: [stamp('MEMORY.md'), ...names.map(stamp)].join('|') };
}

/** Reads the folder again when it changed, and embeds the files new or changed. Never throws. */
export function prepareOwnerMemory() {
  if (_work) return _work;
  if (Date.now() - _state.at < LOOK_MS && _state.sig) return Promise.resolve(true);
  _work = (async () => {
    const l = look();
    if (!l) return false;
    if (l.sig === _state.sig) { _state.at = Date.now(); return true; }
    let index = '';
    try { index = indexText(readFileSync(join(l.dir, 'MEMORY.md'), 'utf8')); } catch {}
    const files = [];
    for (const n of l.names) {
      try {
        const p = parseMemoryFile(readFileSync(join(l.dir, n), 'utf8'));
        if (!p.name && !p.description) continue;
        files.push({ file: n, ...p, key: `${p.name}: ${p.description}` });
      } catch {}
    }
    // Embedded once per name and description, kept beside the database like the labelled sets.
    const cache = readVectors('owner-memory');
    const need = [...new Set(files.map((f) => f.key).filter((k) => !cache.has(k)))];
    for (let i = 0; i < need.length; i += 32) {
      const vs = await embedBatch(need.slice(i, i + 32), 60_000);
      if (!vs) throw new Error('embedder not reachable');
      vs.forEach((v, j) => { cache.set(need[i + j], Float32Array.from(v)); });
    }
    if (need.length) writeVectors('owner-memory', cache, files.map((f) => ({ t: f.key })));
    for (const f of files) f.v = cache.get(f.key) || null;
    _state = { at: Date.now(), sig: l.sig, index, files };
    console.log(`[owner-memory] ${files.length} memory files ready (${need.length} embedded now), index ${index.length} chars`);
    return true;
  })().catch((e) => { console.warn('[owner-memory]', e.message); return false; }).finally(() => { _work = null; });
  return _work;
}
setTimeout(() => { prepareOwnerMemory(); }, 100_000).unref?.();

/**
 * His memory for one line: the index and the closest memory files, as text, or '' when the folder
 * is not there or not read yet. Never waits for the folder to be read: the first turns after a start
 * go without it.
 */
export async function ownerMemoryFor(line) {
  try {
    prepareOwnerMemory();
    if (!_state.index && !_state.files.length) return '';
    const v = await lineVector(String(line || '').slice(0, 1500), 1500);
    const near = closestFiles(v, _state.files);
    const linked = linkedFiles(v, near, _state.files);
    const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
    const parts = [];
    if (_state.index) parts.push(`His memory index (what his own Claude remembers about him, his computers and his projects):\n${_state.index}`);
    if (near.length) parts.push(`The memory notes closest to what he just said:\n${near.map(({ f }) => `## ${f.name}: ${f.description}\n${clip(f.body, OWNER_MEMORY_LIMITS.file)}`).join('\n\n')}`);
    if (linked.length) parts.push(`Notes those notes link to:\n${linked.map(({ f }) => `## ${f.name}: ${f.description}\n${clip(f.body, OWNER_MEMORY_LIMITS.linkedFile)}`).join('\n\n')}`);
    const text = parts.join('\n\n');
    // Sizes and the notes' names only, never his line.
    console.log(`[owner-memory] ${text.length} chars for the smart model, closest notes: ${near.map(({ f, s }) => `${f.name} ${s.toFixed(2)}`).join(', ')}; linked: ${linked.map(({ f }) => f.name).join(', ') || 'none'}`);
    return text;
  } catch { return ''; }
}

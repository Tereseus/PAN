// Add a model to the hub (board 1238, the owner Dec 5: the lists looked fixed, with no way to add
// one). The hub's model lists (Settings > ΠAN: the voice reader, the answer model,
// a big model at home for the smart model) are the models Ollama has here, so adding one is Ollama's
// own pull: the person types a name from Ollama's library (ollama.com/library), the hub downloads it,
// and it shows up in the lists by itself. One pull at a time; the app asks how far it is.
//
// Before it starts, the hub says whether the model will fit: its download size against the disk
// and the memory this computer has. It never deletes anything to make room.

import os from 'os';
import { statfsSync } from 'fs';
import { getOllamaUrl } from './db.js';

// A name as Ollama's library writes it: model, optional namespace and tag. Nothing else.
const NAME = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?(?::[a-z0-9][a-z0-9._-]*)?$/i;
export const validName = (name) => NAME.test(String(name || '').trim()) && String(name).length <= 120;

let job = null;   // { name, status, completed, total, startedAt, endedAt, error }

/** The pull now or the last one, for the app. */
export function pullState() { return job ? { ...job } : null; }

/** Pure: whether a model of this many bytes fits, and a plain line saying so. */
export function fitLine(bytes, { freeDisk = Infinity, totalMem = os.totalmem() } = {}) {
  const gb = (n) => (n / 1e9).toFixed(1);
  if (!bytes) return { fits: true, line: '' };
  if (bytes * 1.1 > freeDisk) return { fits: false, line: `It needs ${gb(bytes)} GB and the hub has ${gb(freeDisk)} GB free.` };
  // A model runs from memory: much over half of it and the rest of ΠAN has no room.
  if (bytes > totalMem * 0.6) return { fits: true, line: `${gb(bytes)} GB: bigger than this hub can run quickly (${gb(totalMem)} GB of memory). Better on a computer with a strong graphics card.` };
  return { fits: true, line: `${gb(bytes)} GB.` };
}

export function freeDiskBytes() {
  try { const s = statfsSync(process.env.OLLAMA_MODELS || os.homedir()); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

/** Starts pulling a model. Returns { ok } or { ok: false, error } (a bad name, one already running). */
export function startPull(name) {
  const n = String(name || '').trim();
  if (!validName(n)) return { ok: false, error: 'That is not a model name. Names look like gemma4:e2b or qwen3:8b.' };
  if (job && job.status === 'pulling') return { ok: false, error: `Already adding ${job.name}.` };
  const url = getOllamaUrl();
  if (!url) return { ok: false, error: 'The hub has no Ollama to add it to.' };
  job = { name: n, status: 'pulling', completed: 0, total: 0, startedAt: Date.now(), endedAt: 0, error: '', fit: '' };
  const mine = job;
  (async () => {
    try {
      const r = await fetch(`${url}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: n, stream: true }) });
      if (!r.ok || !r.body) throw new Error(`Ollama said ${r.status}`);
      const dec = new TextDecoder();
      let buf = '';
      let checked = false;
      for await (const part of r.body) {
        buf += dec.decode(part, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let o; try { o = JSON.parse(line); } catch { continue; }
          if (o.error) throw new Error(o.error);
          if (o.total) {
            mine.total = Math.max(mine.total, o.total);
            mine.completed = Math.min(o.completed || 0, mine.total);
            // The first size Ollama gives is the model's largest part: check it fits once.
            if (!checked) {
              checked = true;
              const f = fitLine(o.total, { freeDisk: freeDiskBytes() });
              mine.fit = f.line;
              if (!f.fits) throw new Error(f.line);
            }
          }
          if (o.status === 'success') mine.status = 'done';
        }
      }
      if (mine.status !== 'done') mine.status = 'done';
      console.log(`[model-pull] added ${n} (${(mine.total / 1e9).toFixed(1)} GB) in ${Math.round((Date.now() - mine.startedAt) / 1000)} s`);
    } catch (e) {
      mine.status = 'failed';
      mine.error = /file does not exist|not found|manifest/i.test(e.message) ? `Ollama has no model called ${n}.` : e.message;
      console.warn(`[model-pull] ${n} failed: ${mine.error}`);
    } finally { mine.endedAt = Date.now(); }
  })();
  console.log(`[model-pull] adding ${n}`);
  return { ok: true, name: n };
}

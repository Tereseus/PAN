// Did a code update make his turns slower? (board 454, Dec 2)
//
// The steward restarts what died; nothing noticed when a working hub got slower. Now each Craft,
// after it starts (a code update is a swap, which starts a new Craft), compares the hub's time to
// the first word of a reply (voice timing 'steps', first_out_ms) for each model: its first real
// turns against the last real turns before it started. Clearly slower (the median 30% and 300 ms
// or more worse, with enough turns on both sides) is kept as a fault, once per start, with the
// numbers (fault-reports.js), so the Reports list and Forge (forge.js) see it.
// Per model, because a different mix of models (more cloud turns one hour) is not a slowdown.
import { readFileSync, existsSync } from 'fs';
import { timingFilesFor } from './voice-timing.js';
import { noteFault } from './fault-reports.js';

export const MIN_AFTER = 12;
export const MIN_BEFORE = 12;
export const LAST_BEFORE = 40;
export const WORSE = { ratio: 1.3, ms: 300 };
const LOOK_BACK_MS = 7 * 86_400_000;

const median = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };

/** Pure: real turns from voice timing lines: [{ at, model, out }] (out = hub time to first word). */
export function turnsFrom(lines) {
  const out = [];
  for (const line of lines) {
    if (!line || line[0] !== '{' || !line.includes('"steps"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r?.stage !== 'steps' || r.bench || !r.parts) continue;
    const ms = r.parts.first_out_ms;
    if (!Number.isFinite(ms) || !r.parts.model_id) continue;
    out.push({ at: r.at, model: r.parts.model_id, out: ms });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Pure: for each model with enough turns on both sides, the median first word before and after
 * startAt. Returns { slower: [{ model, before_ms, after_ms, n_before, n_after }], checked: [...] }.
 */
export function compareAround(turns, startAt, { now = Date.now() } = {}) {
  const byModel = new Map();
  for (const t of turns) {
    if (t.at < now - LOOK_BACK_MS) continue;
    const m = byModel.get(t.model) || { before: [], after: [] };
    (t.at < startAt ? m.before : m.after).push(t.out);
    byModel.set(t.model, m);
  }
  const checked = [], slower = [];
  for (const [model, m] of byModel) {
    const before = m.before.slice(-LAST_BEFORE), after = m.after;
    if (before.length < MIN_BEFORE || after.length < MIN_AFTER) continue;
    const row = { model, before_ms: Math.round(median(before)), after_ms: Math.round(median(after)), n_before: before.length, n_after: after.length };
    checked.push(row);
    if (row.after_ms >= row.before_ms * WORSE.ratio && row.after_ms - row.before_ms >= WORSE.ms) slower.push(row);
  }
  return { slower, checked };
}

function readLines(now) {
  const files = new Set([...timingFilesFor(now), ...timingFilesFor(now - LOOK_BACK_MS)]);
  const lines = [];
  for (const f of files) { try { if (existsSync(f)) lines.push(...readFileSync(f, 'utf8').split('\n')); } catch {} }
  return lines;
}

/**
 * Check this Craft against the turns before it started. Returns the comparison, and keeps a fault
 * for each slower model (once per start). Never throws.
 */
const told = new Set();
export function checkAfterStart({ startAt, now = Date.now(), lines = null, note = noteFault } = {}) {
  try {
    const r = compareAround(turnsFrom(lines || readLines(now)), startAt, { now });
    for (const s of r.slower) {
      if (told.has(s.model)) continue;
      told.add(s.model);
      note('hub', `turns got slower after a code update (${s.model})`.slice(0, 120),
        `first word ${(s.after_ms / 1000).toFixed(1)} s, was ${(s.before_ms / 1000).toFixed(1)} s (${s.n_after} turns after, ${s.n_before} before)`);
      console.log(`[perf-watch] slower after the update: ${s.model} ${s.before_ms} -> ${s.after_ms} ms`);
    }
    return r;
  } catch (e) { console.warn('[perf-watch]', e.message); return { slower: [], checked: [] }; }
}

/** Started once per Craft (server.js): checks every 10 minutes for two days after it started. */
let _started = false;
export function watchPerf({ every = 10 * 60_000, forMs = 2 * 86_400_000 } = {}) {
  if (_started) return;
  _started = true;
  const startAt = Date.now() - Math.round(process.uptime() * 1000);
  const t = setInterval(() => {
    if (Date.now() - startAt > forMs) { clearInterval(t); return; }
    const r = checkAfterStart({ startAt });
    // Every model that could be compared has been: nothing more to learn from this start.
    if (r.checked.length && r.checked.every((c) => told.has(c.model) || c.n_after >= MIN_AFTER * 3)) clearInterval(t);
  }, every);
  t.unref?.();
}

/** Tests: forget what was told. */
export function _reset() { told.clear(); }

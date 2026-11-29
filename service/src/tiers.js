// The phone, hub and smart model cards (task 1131, the owner Nov 28): what runs on each step a
// question climbs, how good it is on ΠAN's benches, and how fast it is for him. The speed is his
// own average from his real turns (voice-timing), never a bench number dressed as his. The app
// draws the cards (android ui/settings/TierCards.kt); routes/model-setup.js serves this.

import { readFileSync, existsSync } from 'fs';

/** A model id in a few words: "Gemma r4", "Gemma e2b", "Syrinx r24", "Qwen3". */
export function shortName(id) {
  const m = String(id || '').replace(/^[a-z]+:(?=[a-z])/i, '').replace(/:latest$/, '');
  if (!m) return '';
  let r;
  if ((r = m.match(/^pan-(gemma|granite|phi)[\w.]*?-r(\d+)/i))) return `${cap(r[1])} r${r[2]}`;
  if ((r = m.match(/^syrinx[\w-]*?-r(\d+)/i))) return `Syrinx r${r[1]}`;
  if ((r = m.match(/^gemma\d*:(e\d+b)/i))) return `Gemma ${r[1]}`;
  if ((r = m.match(/^qwen(\d[\d.]*)-embedding/i))) return `Qwen${r[1]}`;
  if (/^phi4-mini/i.test(m)) return 'Phi 4 mini';
  if ((r = m.match(/^(phi|qwen|granite|llama|mistral)([\d.]*)/i))) return `${cap(r[1])}${r[2] ? ' ' + r[2] : ''}`;
  return m;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

let _bench;
function benchTable() {
  if (_bench !== undefined) return _bench;
  try { _bench = JSON.parse(readFileSync(new URL('./tier-bench.json', import.meta.url), 'utf8')); } catch { _bench = {}; }
  return _bench;
}
/** The bench line for a model in one row ("88% right · 5.3 s"), or "not benched yet". */
export function benchFor(row, id, table = benchTable()) {
  const t = table[row] || {};
  const key = Object.keys(t).find((k) => String(id || '').toLowerCase().includes(k.toLowerCase()));
  return key ? t[key] : 'not benched yet';
}

const TIER_OF = { phone: 'phone', hub: 'hub', cloud: 'smart' };
const DAYS = 14;
const LAST = 30;

/**
 * His average first word per step from the timing lines of his real turns: the phone's own clock
 * (stage "phone", first_ms: from the end of his line to the first word he heard) where the phone
 * sent it, else the hub's (parts.first_out_ms). The step is where the answer was made (turn-parts.js
 * tier). The last 30 turns per step within 14 days. { phone, hub, smart }: { avg_ms, turns } or null.
 */
export function tierSpeeds(lines, now = Date.now()) {
  const since = now - DAYS * 86_400_000;
  const turns = new Map();
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (!r?.turn || r.bench || !(r.at >= since)) continue;
    const t = turns.get(r.turn) || {};
    if (r.stage === 'steps' && r.parts) { t.tier = r.parts.tier; t.hub = r.parts.first_out_ms; t.at = r.at; }
    if (r.stage === 'phone' && Number.isFinite(r.first_ms)) t.phone = r.first_ms;
    turns.set(r.turn, t);
  }
  const by = { phone: [], hub: [], smart: [] };
  for (const t of turns.values()) {
    const step = TIER_OF[t.tier];
    const ms = Number.isFinite(t.phone) ? t.phone : t.hub;
    if (step && Number.isFinite(ms) && ms > 0) by[step].push({ at: t.at || 0, ms });
  }
  const out = {};
  for (const [step, list] of Object.entries(by)) {
    const last = list.sort((a, b) => a.at - b.at).slice(-LAST);
    out[step] = last.length ? { avg_ms: Math.round(last.reduce((s, x) => s + x.ms, 0) / last.length), turns: last.length } : null;
  }
  return out;
}

/** The lines of the timing files that can hold the last two weeks. */
export function timingLines(files) {
  const out = [];
  for (const f of [...new Set(files)]) {
    if (!existsSync(f)) continue;
    try { out.push(...readFileSync(f, 'utf8').split('\n')); } catch {}
  }
  return out;
}

/**
 * The hub card's lines, read live. setting(key) gives a settings value, jobModel(caller) the model
 * a background job uses (llm.js getModelForCaller). Each: { label, model, name, bench } or a group.
 */
export function hubRows(setting, jobModel) {
  // "bench=<model>" is a setting for the benchmark devices only: for him that part is off.
  const row = (label, key, raw) => {
    const model = /^bench=/.test(String(raw || '')) ? '' : String(raw || '');
    return { label, model, name: shortName(model) || (raw ? 'off' : 'none set'), bench: model ? benchFor(key, model) : '' };
  };
  return [
    row('Talks', 'talks', setting('voice_student_model')),
    row('Answers', 'answers', setting('voice_world_model')),
    { label: 'Services', group: [
      row('Dream cycle', 'dream', jobModel('dream')),
      row('Steward', 'steward', jobModel('smart-steward')),
      row('Memory filing', 'memory', jobModel('consolidation')),
      row('Task check', 'tasks', jobModel('task-reconcile')),
      row('Safety scan', 'scan', setting('guardian_model')),
      row('Privacy level', 'privacy', setting('sensitivity_model')),
    ] },
    { label: 'Voice ID', model: 'campplus', name: 'CAM++', bench: benchFor('voiceid', 'campplus') },
    row('Memory search', 'search', setting('embedding_model')),
  ];
}

// The hub card's Test: three made-up questions (never his lines) through the real turn path as
// bench turns, so nothing is kept. Waits while he talks.
export const TEST_LINES = [
  'What is the capital of Portugal?',
  'How many legs does a spider have?',
  'Give me a good name for a goldfish.',
];

// The phone, hub and smart model cards (task 1131, the owner Nov 28): what runs on each step a
// question climbs, how good it is on ΠAN's benches, and how fast it is for him. The speed is his
// own average from his real turns (voice-timing), never a bench number dressed as his. The app
// draws the cards (android ui/settings/TierCards.kt); routes/model-setup.js serves this.

import { readFileSync, existsSync } from 'fs';

/** A model id in a few words: "Gemma r4", "Gemma e2b", "Syrinx r24", "Qwen3". */
export function shortName(id) {
  if (/(^|:)moondream/i.test(String(id || ''))) return 'Moondream';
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
 * a background job uses (llm.js getModelForCaller). Each: { label, about, model, name, bench } or a
 * group. A line ΠAN can change also has key (its setting) and choices [{ id, name, bench }]
 * (choices: voice-picks.js pickChoices, the models on this hub). about says what the job is in plain
 * words: the owner, Dec 6, found Moondream with nothing saying what it does.
 */
export function hubRows(setting, jobModel, { choices = {} } = {}) {
  // "bench=<model>" is a setting for the benchmark devices only: for him that part is off.
  const row = (label, key, raw, about, pick) => {
    const model = /^bench=/.test(String(raw || '')) ? '' : String(raw || '');
    const r = { label, about, model, name: shortName(model) || (raw ? 'off' : 'none set'), bench: model ? benchFor(key, model) : '' };
    const list = pick ? choices[pick] : null;
    if (list?.length) {
      r.key = pick;
      r.choices = list.map((id) => ({ id, name: shortName(id), bench: benchFor(key, id) }));
    }
    return r;
  };
  return [
    row('Talks', 'talks', setting('voice_student_model'),
      'Reads everything you say first: whether it is meant for ΠAN, answers short things itself, hands the rest up.', 'voice_student_model'),
    row('Answers', 'answers', setting('voice_world_model'),
      'Answers what is handed up: questions, facts, anything that needs a moment of thought.', 'voice_world_model'),
    { label: 'Hearing', about: 'Hears your recording again, more exactly than the phone. ΠAN answers from this.',
      model: 'parakeet', name: 'Parakeet', bench: benchFor('hearing', 'parakeet') },
    row('Pictures', 'pictures', setting('photo_reader') || 'moondream:latest',
      'Says what is in a photo or what the camera sees, when you ask ΠAN to look.'),
    { label: 'Services', about: 'Jobs ΠAN does by itself in the background.', group: [
      row('Dream cycle', 'dream', jobModel('dream'), 'Goes over the day at night and links what belongs together.'),
      row('Steward', 'steward', jobModel('smart-steward'), 'Notices things that need doing and suggests them.'),
      row('Memory filing', 'memory', jobModel('consolidation'), 'Turns talk into facts ΠAN keeps about you.'),
      row('Task check', 'tasks', jobModel('task-reconcile'), 'Marks tasks done when you finish them.'),
      row('Safety scan', 'scan', setting('guardian_model'), 'Checks what comes in for anything harmful.'),
      row('Privacy level', 'privacy', setting('sensitivity_model'), 'Decides how private each thing is before anything leaves.'),
    ] },
    { label: 'Voice ID', about: "Knows your voice from other people's.", model: 'campplus', name: 'CAM++', bench: benchFor('voiceid', 'campplus') },
    row('Memory search', 'search', setting('embedding_model'), 'Finds what you said before when ΠAN needs it.'),
  ];
}

// The hub card's Test: three made-up questions (never his lines) through the real turn path as
// bench turns, so nothing is kept. Waits while he talks.
export const TEST_LINES = [
  'What is the capital of Portugal?',
  'How many legs does a spider have?',
  'Give me a good name for a goldfish.',
];

/**
 * Where his turns' time goes (board 1065, Dec 2), from the timing lines of his real turns of the
 * last 14 days, last 30 turns per voice model. Each part is a median in ms:
 *   sending: the phone sending his line (stage phone up_ms)
 *   hub: the hub hearing it again and its checks before a model (parts.hub_ms)
 *   reading: the model reading its prompt (the turn's reads rows, read_ms)
 *   writing: the model's first words after reading, waiting for the model included
 *   voice: the first words back to the phone and its voice starting (what is left of first_ms)
 * And each model's speed over all its rows: reading and writing in tokens a second, against the
 * owner's targets (read 400 to 500, write 30, first word about 0.7 s; Dec 1).
 * -> { models: [{ model, name, turns, first_ms, parts, read_per_s, write_per_s }], target }
 */
export const SPEED_TARGET = { read_per_s: 400, write_per_s: 30, first_ms: 700 };
export function turnBreakdown(lines, now = Date.now()) {
  const since = now - DAYS * 86_400_000;
  const turns = new Map();
  const speed = new Map();   // model -> { fresh, read_ms, wrote, write_ms }
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (!r?.turn || r.bench || !(r.at >= since)) continue;
    const t = turns.get(r.turn) || { read_ms: 0 };
    if (r.stage === 'steps' && r.parts) Object.assign(t, { at: r.at, model: r.parts.model_id, hub: r.parts.hub_ms, out: r.parts.first_out_ms, first: r.parts.model_first_ms });
    if (r.stage === 'phone') Object.assign(t, { up: r.up_ms, phone_first: r.first_ms });
    if (r.stage === 'reads') {
      if (Number.isFinite(r.read_ms) && r.part !== 'ahead') t.read_ms += r.read_ms;
      const k = r.model || r.server || '';
      const s = speed.get(k) || { fresh: 0, read_ms: 0, wrote: 0, write_ms: 0 };
      if (r.fresh > 0 && r.read_ms > 0) { s.fresh += r.fresh; s.read_ms += r.read_ms; }
      if (r.wrote > 1 && r.write_ms > 0) { s.wrote += r.wrote; s.write_ms += r.write_ms; }
      speed.set(k, s);
      if (!t.server) t.server = k;
    }
    turns.set(r.turn, t);
  }
  const med = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? Math.round(v[Math.floor(v.length / 2)]) : null; };
  const byModel = new Map();
  for (const t of turns.values()) {
    if (!t.model || !Number.isFinite(t.first)) continue;
    const list = byModel.get(t.model) || [];
    list.push(t);
    byModel.set(t.model, list);
  }
  const models = [];
  for (const [model, all] of byModel) {
    const list = all.sort((a, b) => (a.at || 0) - (b.at || 0)).slice(-LAST);
    const parts = {
      sending: med(list.map((t) => t.up)),
      hub: med(list.map((t) => t.hub)),
      reading: med(list.map((t) => (t.read_ms > 0 ? t.read_ms : null))),
      writing: med(list.map((t) => (Number.isFinite(t.first) ? Math.max(0, t.first - (t.read_ms || 0)) : null))),
      voice: med(list.map((t) => (Number.isFinite(t.phone_first) && Number.isFinite(t.up) && Number.isFinite(t.out) ? Math.max(0, t.phone_first - t.up - t.out) : null))),
    };
    const key = [...speed.keys()].find((k) => k && (model.includes(k) || k.includes(model.replace(/^reader:/, '')))) || (model.startsWith('reader:') ? 'reader' : null);
    const s = key ? speed.get(key) : null;
    models.push({
      model, name: shortName(model.replace(/^reader:/, '')), turns: list.length,
      first_ms: med(list.map((t) => (Number.isFinite(t.phone_first) ? t.phone_first : t.out))),
      parts,
      read_per_s: s?.read_ms ? Math.round(s.fresh / (s.read_ms / 1000)) : null,
      write_per_s: s?.write_ms ? Math.round(s.wrote / (s.write_ms / 1000) * 10) / 10 : null,
    });
  }
  models.sort((a, b) => b.turns - a.turns);
  return { models, target: SPEED_TARGET };
}

// Board 1132 (Dec 11): the made-up lines a Talks or Answers model is tried on before he switches to it
// (routes/model-setup.js POST /tiers/try), and the result of one run.
export const TRY_LINES = [
  'What is the capital of Portugal?',
  'How many legs does a spider have?',
  'Give me a good name for a goldfish.',
  'Why is the sky blue?',
  'Name three things I need to make pancakes.',
  'How far is the moon, roughly?',
];
/** Answered lines and the average first word of a run, from the first words each line got (null: none). */
export function trialResult(firsts, of) {
  const got = firsts.filter((x) => x != null);
  return { answered: got.length, of, avg_ms: got.length ? Math.round(got.reduce((a, b) => a + b, 0) / got.length) : null };
}

// The smart model picker (task 1091, the owner Nov 27). The smart model is the person's own big
// model: whatever terminal they signed in with (Claude Code, Codex, Antigravity), or a big model on
// their own Ollama. ΠAN hands it the hard turns (a laid-out problem, router.js) and never pays for it.
// This file lists what THIS hub can use and keeps the person's pick in the setting `smart_model`.
// The list is built on the hub, so it only offers what the hub itself can start. Whether Claude is
// signed in is smart-model.js (Setup's check); this file is only the pick.

import { readFileSync } from 'fs';
import { get, run, getOllamaUrl } from './db.js';
import { terminalsHere } from './cli-models.js';
import { ownLine, testMinutes } from './smart-model-test.js';
import { checkSmartModel } from './smart-model.js';
import { claudeLimited } from './smart-ready.js';

export const DEFAULT_SMART_MODEL = 'anthropic:claude-sonnet-5-5';

// "Not now" on the smart model screen (Setup, the phone's cards) saves this.
export const NO_SMART_MODEL = 'none';

function savedPick() {
  try {
    const row = get("SELECT value FROM settings WHERE key = 'smart_model'");
    return row ? String(row.value).replace(/^"|"$/g, '').trim() : '';
  } catch { return ''; }
}

/** The person's pick, read per turn; Claude when nothing (or "not now") is picked. */
export function smartModel() {
  const v = savedPick();
  return v && v !== NO_SMART_MODEL ? v : DEFAULT_SMART_MODEL;
}

// Whether Claude is signed in comes from smart-model.js, which starts the Claude program: its
// answer is kept here and asked again in the background every ten minutes, never on a turn.
let claudeState = null;
let claudeAt = 0;
function refreshClaude() {
  if (Date.now() - claudeAt < 10 * 60_000) return;
  claudeAt = Date.now();
  checkSmartModel().then((v) => { claudeState = v?.state || null; }).catch(() => {});
}

/**
 * Null when there is a smart model to ask. Else why not: 'skipped' (he said not now) or
 * 'signed_out' / 'missing' (Claude is picked but not signed in, or not there). Board 1128.
 */
export function smartModelMissing() {
  const v = savedPick();
  if (v === NO_SMART_MODEL) return 'skipped';
  if (smartModel().startsWith('anthropic:')) {
    refreshClaude();
    if (claudeState === 'signed_out' || claudeState === 'missing') return claudeState;
    // Claude said the plan's limit is reached (smart-ready.js, status 429): every smart line failed
    // and went to the hub model with the whole smart prompt, 20 to 30 s a turn (Dec 12).
    if (claudeLimited()) return 'limited';
  }
  return null;
}

/** What ΠAN says, instead of guessing, when a turn needs the smart model and there is none. */
export function noSmartModelLine(why) {
  if (why === 'signed_out') return "That one needs your smart model, and Claude isn't signed in on your computer. You can sign in again from Settings, at the top.";
  if (why === 'limited') return "That one needs your smart model, and your Claude plan has used up its limit for now. I'll use it again once the limit resets.";
  if (why === 'missing') return "That one needs your smart model, and the Claude program on your computer is missing. Running Setup again on your computer puts it back.";
  return "That one needs a smart model, and you haven't added one yet. You can add one in Settings, at the top.";
}

// Antigravity's own default model took 12 to 16 s on the trains problem; its flash model about 9 s
// (cli-models.js, Nov 27). Gemini 4 Hydrogen on low got 19 of 20 project questions in about 6 s, as
// many as the default and twice as fast (the twin bench, Nov 27), so it is the faster choice.
const TERMINAL_CHOICES = {
  codex: [{ suffix: '', note: 'Your ChatGPT sign in. About 4 to 14 seconds.' }],
  agy: [
    { suffix: '', note: 'Your Google sign in. About 12 to 16 seconds.' },
    { suffix: ':gemini-4-hydrogen-low', label: 'Antigravity, faster', note: 'Your Google sign in, Gemini 4 Hydrogen on low. About 6 seconds.' },
  ],
};

const CLAUDE_CHOICES = [
  { id: DEFAULT_SMART_MODEL, name: 'Claude Sonnet 5.5', note: 'Your Claude sign in. The best all round.' },
  { id: 'anthropic:claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Your Claude sign in. The quickest Claude, a little less careful. Uses your plan the least.' },
  { id: 'anthropic:claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Your Claude sign in. The most careful, a little slower to start. Uses up your plan the fastest.' },
];

// Only a big model counts: ΠAN's own small ones (the hub's primary model, the background and
// vision models) are already busy with their own work and are not smart models. Embedding, speech
// and vision models are not talkers. 12 GB is about a 20B model at 4 bits; on the hub (Nov 27) that
// leaves only Claude, which is right: it has no big local model.
const NOT_A_TALKER = /embed|whisper|minilm|bge|nomic|rerank|vl\b|-v\b|-v:|vision|llava|^pan-|^syrinx/i;
const MIN_LOCAL_BYTES = 12e9;

/** Every model on the hub's Ollama that can talk, any size: [{ name, size }] (model-catalog.js hubRows). */
export async function hubTalkers() {
  try {
    const url = getOllamaUrl();
    if (!url) return [];
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return [];
    const { models = [] } = await r.json();
    return models.filter((m) => m?.name && !NOT_A_TALKER.test(m.name)).map((m) => ({ name: m.name, size: Number(m.size) || 0 }));
  } catch { return []; }
}

async function localModels() {
  try {
    const url = getOllamaUrl();
    if (!url) return [];
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return [];
    const { models = [] } = await r.json();
    return models
      .filter((m) => m?.name && !NOT_A_TALKER.test(m.name) && Number(m.size || 0) >= MIN_LOCAL_BYTES)
      .sort((a, b) => Number(b.size) - Number(a.size))
      .map((m) => ({
        id: `ollama:${m.name}`,
        name: m.name,
        kind: 'local',
        note: `On your own computer, ${(Number(m.size) / 1e9).toFixed(1)} GB. Slow without a strong graphics card.`,
      }));
  } catch { return []; }
}

/** Every smart model this hub can use, the person's own logins first, then local models. */
export async function smartModelChoices() {
  // The owner, Dec 4: pick Sonnet, Haiku or Opus. One Claude sign in gives all three; each is kept
  // open the same way (smart-ready.js). Speeds and scores: bench-reference.json, kept open.
  const out = CLAUDE_CHOICES.map((c) => ({ ...c, kind: 'terminal' }));
  for (const t of terminalsHere()) {
    for (const c of TERMINAL_CHOICES[t.id] || [{ suffix: '', note: 'Your own sign in.' }]) {
      out.push({ id: `cli:${t.id}${c.suffix}`, name: c.label || t.name.replace(/\s*\(.*\)$/, ''), kind: 'terminal', note: c.note });
    }
  }
  // OpenRouter, once connected (openrouter-connect.js, board 1127): pay per question from their own credit.
  try {
    const { openRouterConnected, OPENROUTER_DEFAULT } = await import('./openrouter-connect.js');
    if (openRouterConnected()) out.push({ id: OPENROUTER_DEFAULT, name: 'DeepSeek V4.1 Flash (OpenRouter)', kind: 'openrouter',
      note: 'Your OpenRouter account, paid per question from its credit. Your hard questions go to OpenRouter and DeepSeek. About 1 second.' });
  } catch {}
  out.push(...await localModels());
  for (const c of out) {
    const b = benchLine(c.id); if (b) c.bench = b;
    // The person's own test of this choice on this hub (smart-model-test.js), and how long one takes.
    const own = ownLine(c.id); if (own) c.own = own;
    c.test_min = testMinutes(c.id, reference());
  }
  return out;
}

// Our own numbers, shipped with ΠAN (bench-reference.json, the made-up twin of the project bench,
// so the same questions for everyone): what a choice will probably give, until the person's own
// bench says otherwise (task 1098).
let _ref;
function reference() {
  if (_ref !== undefined) return _ref;
  try { _ref = JSON.parse(readFileSync(new URL('./bench-reference.json', import.meta.url), 'utf8')); } catch { _ref = null; }
  return _ref;
}
/** "Our test: 19 of 20 project questions right, about 6.5 s", or '' when we have no number. */
export function benchLine(id) {
  const r = reference();
  const m = r?.models?.[id];
  if (!m) return '';
  const time = m.first_s != null ? `first word in about ${m.first_s} s` : `about ${m.whole_s} s an answer`;
  return `Our test: ${m.right} of ${m.of} ${r.bench_short} right, ${time}.`;
}

// Any OpenRouter row of the daily catalog (model-catalog.js, board 1274), once OpenRouter is connected.
async function fromCatalog(id) {
  if (!/^openrouter:\S+$/.test(id)) return false;
  try {
    const { openRouterConnected } = await import('./openrouter-connect.js');
    if (!openRouterConnected()) return false;
    return (await import('./model-catalog.js')).inCatalog(id);
  } catch { return false; }
}

/** Saves the pick if this hub offers it. Returns the saved id, or null for a choice it does not have. */
export async function setSmartModel(id) {
  const want = String(id || '').trim();
  if (want === NO_SMART_MODEL) {
    run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model', :v, datetime('now','localtime'))", { ':v': want });
    return want;
  }
  const choices = await smartModelChoices();
  if (!choices.some((c) => c.id === want) && !(await fromCatalog(want))) return null;
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('smart_model', :v, datetime('now','localtime'))", { ':v': want });
  return want;
}

/**
 * What the person could still add (board 1238, the owner Dec 5: the list looked fixed, with no way
 * to add one). Every kind of smart model ΠAN can use that this hub does not have yet, with what
 * to do, in plain words. Nothing here signs in or installs anything: sign ins stay the person's.
 */
export async function smartModelAdds() {
  const out = [];
  const here = new Set(terminalsHere().map((t) => t.id));
  if (!here.has('codex')) out.push({ id: 'codex', name: 'ChatGPT', how: 'Install OpenAI\'s Codex on your hub computer and sign in with your ChatGPT account. It shows up here by itself.' });
  if (!here.has('agy')) out.push({ id: 'agy', name: 'Gemini', how: 'Install Google\'s Antigravity on your hub computer and sign in with your Google account. It shows up here by itself.' });
  try {
    const { openRouterConnected } = await import('./openrouter-connect.js');
    if (!openRouterConnected()) out.push({ id: 'openrouter', name: 'OpenRouter (many models, pay per question)', how: 'On your hub computer, open localhost:7777/api/v1/setup/smart-model/openrouter/start in a browser and sign in. You can set a spending limit there.' });
  } catch {}
  if (!(await localModels()).length) out.push({ id: 'local', name: 'A big model at home', how: 'Add a model of 12 GB or more under Hub models below (it needs a strong graphics card to be quick). Nothing leaves your home.' });
  return out;
}

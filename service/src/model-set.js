// The models a ΠAN on someone's own computer runs (../model-set.json), and the settings
// that point ΠAN at the ones that are really there. Pure rules: no database, no network.
// The route that uses them is routes/model-setup.js; PAN Setup calls it after it has
// downloaded the models.
//
// A setting is only ever filled in when it is empty. What a person chose stays.

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));

export function loadModelSet(path = join(here, '..', 'model-set.json')) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Which set fits this computer. Under 24 GB the speech models for other languages and MADLAD stay out. */
export function pickSet(ramGB) {
  return Number(ramGB) >= 24 ? 'full' : 'light';
}

/** The models of a set, in the order to download them: small and needed first. */
export function wanted(modelSet, set) {
  const order = ['memory', 'talk', 'questions', 'backup', 'photos', 'sorting'];
  return modelSet.models
    .filter((m) => m.sets.includes(set))
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
}

/**
 * The local model that does the background jobs and backs a turn up: the backup entry when the
 * list has one, else the questions model (the hub runs one model for both). null when neither.
 */
export function backupModel(modelSet) {
  const by = (role) => (modelSet.models || []).find((m) => m.role === role);
  return by('backup') || by('questions') || null;
}

/** "gemma4:e2b" and "gemma4:e2b:latest"-style differences: Ollama lists "name:tag", a bare name means ":latest". */
function norm(name) {
  const n = String(name || '').trim().toLowerCase();
  return n.includes(':') ? n : `${n}:latest`;
}

function has(have, name) {
  const want = norm(name);
  return have.some((h) => norm(h) === want);
}

/**
 * The settings for the models that are on this computer.
 * @param {object}   modelSet  model-set.json
 * @param {string[]} have      model names Ollama lists
 * @param {object}   current   settings already saved (key -> value). A non empty one is left alone.
 * @param {object}   opts      serverExe: the llama.cpp llama-server PAN Setup put here, if any
 * @returns {{ set: object, missing: string[], voice: boolean }}
 *   set: settings to write; missing: roles with no model here; voice: ΠAN can talk with these.
 */
export function settingsForModels(modelSet, have, current = {}, { serverExe = '' } = {}) {
  const by = Object.fromEntries(modelSet.models.map((m) => [m.role, m]));
  const here = (role) => (by[role] && has(have, by[role].name) ? by[role].name : null);
  const standIn = by.questions?.standIn || null;

  // The settings with `questions` as the questions model (null: none here).
  const plan = (questions) => {
    const want = {};
    const missing = [];
    const backup = here('backup') || questions;
    const sorting = here('sorting') || backup; // one model does the sorting too, as on the hub
    const talk = here('talk');
    const memory = here('memory');
    const photos = here('photos');

    if (have.length) want.ollama_url = modelSet.ollama.url;
    if (serverExe) want.model_server_exe = serverExe;
    if (backup) {
      want.ai_model = `ollama:${backup}`;
      want.ai_fallback_chain_voice = JSON.stringify([`ollama:${backup}`]);
      want.job_models = JSON.stringify({ 'smart-steward': `ollama:${backup}` });
    } else missing.push('backup');
    if (sorting) {
      for (const key of ['routing_local_model', 'guardian_model', 'sensitivity_model', 'c2d_local_model']) want[key] = sorting;
    } else missing.push('sorting');
    if (memory) {
      want.embedding_model = memory;
      want.embedding_dim = '1024';
    } else missing.push('memory');
    if (photos) want.photo_reader = photos; else missing.push('photos');
    if (talk) want.voice_student_model = `reader:${talk}`; else missing.push('talk');
    if (questions) {
      // The computer's own model answers real questions and every line the talking model
      // hands up (router.js worldQuestionsOn, hubPathsOn): no cloud and no key. It runs on
      // ΠAN's own llama-server (hub-llm.js), as on the hub.
      want.voice_world_model = `ollama:${questions}`;
      want.voice_world_questions = 'cloud';
      want.voice_hub_paths = 'all';
      want.hub_model_server = 'on';
    } else missing.push('questions');
    return { want, missing };
  };

  const questions = here('questions') || (standIn && has(have, standIn) ? standIn : null);
  const { want, missing } = plan(questions);
  // A stand in that Setup itself put there gives way when the real model arrives: every setting
  // that still holds what the stand in would have set takes the real model.
  const asStandIn = standIn ? plan(standIn).want : {};
  const set = {};
  for (const [key, value] of Object.entries(want)) {
    const now = String(current[key] ?? '').replace(/^"|"$/g, '').trim();
    if (!now || (asStandIn[key] !== undefined && now === asStandIn[key] && now !== value)) set[key] = value;
  }
  return { set, missing, voice: !!here('talk') };
}

/**
 * Where ΠAN's own model is published, or null while it is not (model-set.json holds TODO
 * placeholders until the owner's Hugging Face repo is public). Then Setup needs -OwnModels.
 */
export function ownModelUrl(model) {
  const d = model?.download || {};
  if (!/^[\w.-]+\/[\w.-]+$/.test(d.repo || '') || !/^[0-9a-f]{40}$/.test(d.rev || '') || !/^[0-9a-f]{64}$/.test(d.sha256 || '')) return null;
  return `https://huggingface.co/${d.repo}/resolve/${d.rev}/${d.file || model.file}`;
}

/** The translator's model folders for a set, small first. */
export function translatorModels(modelSet, set) {
  return (modelSet.translator?.models || []).filter((m) => m.sets.includes(set)).sort((a, b) => a.gb - b.gb);
}

/** The translator's quickmt pair folders for a set. */
export function translatorPairs(modelSet, set) {
  return (modelSet.translator?.pairs || []).filter((m) => m.sets.includes(set));
}

/** Where one file of a translator model is downloaded from: the publisher's repo, at a fixed revision. */
export function translatorFileUrl(model, file) {
  return `https://huggingface.co/${model.repo}/resolve/${model.rev}/${file.name}`;
}

/** The speech model folders for a set (hub-asr.js, voice-id.js), small first. */
export function speechModels(modelSet, set) {
  return (modelSet.speech?.models || []).filter((m) => m.sets.includes(set)).sort((a, b) => a.gb - b.gb);
}

/** Where one file of a speech model comes from: its own address, else the Hugging Face repo at its revision. */
export function speechFileUrl(model, file) {
  return file.url || translatorFileUrl(model, file);
}

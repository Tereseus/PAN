// A model ΠAN names that is not on this computer answers with the main model instead (the owner,
// Dec 1: "anything that's missing, it should be picking up the main model"). Stock models named
// in code as defaults (gemma4:e2b, gemma4:e4b, qwen3:4b, phi4-mini...) were deleted from the hub
// that day; a call naming one goes to the main model (setting ai_model), a picture to the photo
// reader (setting photo_reader). An embedding model is never swapped: its vectors would not match.
// Models on another computer (a url in custom_models) are left alone.
import { get } from './db.js';

const TTL_MS = 5 * 60_000;
const _lists = new Map();   // url -> { at, names: Set }

const norm = (n) => { const s = String(n || '').trim().toLowerCase(); return s.includes(':') ? s : `${s}:latest`; };
const setting = (key) => { try { return String(get(`SELECT value FROM settings WHERE key = '${key}'`)?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; } };

async function installed(url, fetchImpl = fetch) {
  const hit = _lists.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.names;
  try {
    const r = await fetchImpl(`${url}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return hit?.names || null;
    const names = new Set(((await r.json()).models || []).map((m) => norm(m.name)));
    _lists.set(url, { at: Date.now(), names });
    return names;
  } catch { return hit?.names || null; }
}

/** The main text model, bare ("pan-gemma-r4:latest"), or '' when it is not an Ollama model. */
export function mainModel() {
  for (const key of ['ai_model', 'voice_world_model']) {
    const v = setting(key);
    if (v.startsWith('ollama:')) return v.slice('ollama:'.length);
  }
  return '';
}

/**
 * The model to call: `model` when it is installed (or nothing is known), else the stand in.
 * @param {string} url    the Ollama the call goes to
 * @param {string} model  bare Ollama name
 * @param {{vision?: boolean, fetchImpl?: Function, main?: string, photo?: string}} opts
 */
export async function presentModel(url, model, { vision = false, fetchImpl = fetch, main = null, photo = null } = {}) {
  if (!model || /embed/i.test(model)) return model;
  const names = await installed(url, fetchImpl);
  if (!names || names.has(norm(model))) return model;
  const stand = vision ? (photo ?? (setting('photo_reader') || 'moondream:latest')) : (main ?? mainModel());
  if (!stand || norm(stand) === norm(model) || !names.has(norm(stand))) return model;
  console.log(`[ollama] ${model} is not on this computer - ${stand} answers`);
  return stand;
}

export function _resetPresent() { _lists.clear(); }

/**
 * The model a background job uses on his own data: the job's own pick (job_models, set in the app),
 * else the main model he picked (ai_model), else the hub model. Only a model on his own computers
 * (ollama:), because these jobs read his notes and talk and his data never goes to an outside API.
 * '' when none is local.
 */
export function localModelFor(job) {
  const local = (m) => (/^ollama:\S+$/.test(String(m || '')) ? m : '');
  let pick = '';
  try { pick = JSON.parse(setting('job_models') || '{}')[job] || ''; } catch {}
  return local(pick) || local(setting('ai_model')) || local(setting('voice_world_model'));
}

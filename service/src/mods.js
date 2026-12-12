// ΠAN mods (board 1299, the owner Dec 7 2026): add-ons a person chooses to turn on. ΠAN itself is
// plain AGPL v3; a mod is optional and off until its owner turns it on (app Settings > Mods). Each
// mod is a folder in <repo>/mods with a mod.json (mods/README.md). The first is the Data Dividend.
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'mods');

/** Pure: a manifest as the app gets it, or null when it is not a usable mod.json. */
export function modFrom(j, folder = '') {
  if (!j || typeof j !== 'object') return null;
  const id = String(j.id || folder || '').trim();
  const name = String(j.name || '').trim();
  if (!id || !name || !/^[a-z0-9-]+$/.test(id)) return null;
  const builtin = j.builtin === true;
  // A mod from outside ΠAN has no switch of its own: it uses the one behind the gate (/mods/:id/switch).
  const sw = builtin && typeof j.switch === 'string' && j.switch.startsWith('/api/v1/') ? j.switch : (builtin ? null : `/api/v1/mods/${id}/switch`);
  return {
    id, name, about: String(j.about || '').trim().slice(0, 600), switch: sw, ready: j.ready === true && !!sw,
    builtin, needs: needsFrom(j.needs), rule: String(j.rule || '').trim().slice(0, 2000),
    ...(builtin && j.memory_note ? { memory_note: String(j.memory_note).slice(0, 300) } : {}),
  };
}

// ── What a mod needs, and the gate before it switches on (board 1133, the owner Dec 11) ──
// The owner's decision: a mod reads memory only as far as the person allows for that mod, nothing by
// default; the gate (what it needs, the checks, the safety scan) comes before anything else. And his
// hard line: nothing that pays, buys or moves money, ever.

export const MEMORY_LEVELS = ['none', 'own', 'allowed'];   // nothing / its own notes / what the person allows
const NEED_KEYS = ['memory', 'tools', 'voice', 'outside', 'money'];

/** Pure: a mod's needs as the gate reads them, with what is wrong. A mod that says nothing needs nothing. */
export function needsFrom(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const problems = [];
  if (!raw) problems.push('It does not say what it needs.');
  for (const k of Object.keys(r)) if (!NEED_KEYS.includes(k)) problems.push(`It asks for "${k}", which ΠAN does not give.`);
  const memory = MEMORY_LEVELS.includes(r.memory) ? r.memory : 'none';
  if (r.memory != null && !MEMORY_LEVELS.includes(r.memory)) problems.push(`Its memory need "${r.memory}" is not one of ${MEMORY_LEVELS.join(', ')}.`);
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 40) : []);
  return { memory, tools: list(r.tools), voice: r.voice === true, outside: list(r.outside), money: r.money === true, problems };
}

/** Pure: the memory a mod gets: the lower of what it asks for and what the person allows (default nothing). */
export function memoryFor(needs, allowed) {
  const ask = MEMORY_LEVELS.indexOf(needs?.memory || 'none');
  const give = MEMORY_LEVELS.indexOf(MEMORY_LEVELS.includes(allowed) ? allowed : 'none');
  return MEMORY_LEVELS[Math.max(0, Math.min(ask, give))];
}

/**
 * The gate: may this mod switch on? { ok, problems, scan, at }. Checks, in order: it says what it
 * needs; nothing with money (never); every tool it asks for is one of ΠAN's own; no voice path
 * change until a mod can bring its voice bench; no code of its own (ΠAN does not run a mod's code
 * yet: a mod is its rule and the tools it names); its rule and words pass the safety scan.
 * ΠAN's own mods (builtin) are reviewed code and pass the first steps; they still say what they need.
 */
export async function gateMod(mod, { root = ROOT, toolNames, scan } = {}) {
  const problems = [...(mod.needs?.problems || [])];
  const n = mod.needs || needsFrom(null);
  if (n.money) problems.push('It asks to touch money. ΠAN never gives that to anything.');
  if (!mod.builtin) {
    const known = new Set(toolNames || (await import('./smart-tools.js')).TOOLS.map((t) => t.name));
    for (const t of n.tools) if (!known.has(t)) problems.push(`It asks for a tool ΠAN does not have: ${t}.`);
    if (n.voice) problems.push('It changes how ΠAN listens or speaks; that needs its own voice bench, which mods cannot bring yet.');
    try {
      const code = readdirSync(join(root, mod.id)).filter((f) => /\.(c?js|mjs|ts|py|sh|bat|ps1|exe|dll|so|wasm|jar|apk)$/i.test(f));
      if (code.length) problems.push(`It brings code of its own (${code.slice(0, 3).join(', ')}); ΠAN does not run a mod's code.`);
    } catch { problems.push('Its folder could not be read.'); }
  }
  let scanned = null;
  const words = [mod.name, mod.about, mod.rule].filter(Boolean).join('\n');
  if (!mod.builtin && words.trim()) {
    try {
      const doScan = scan || (await import('./guardian.js')).scan;
      const r = await doScan(words, { source: 'mod', sourceId: mod.id, caller: 'mods.gateMod' });
      scanned = { classification: r.classification, risk: r.riskScore, decision: r.decision };
      if (!r.allowed || r.classification === 'hostile' || r.classification === 'suspicious') problems.push(`The safety scan marked its words ${r.classification}.`);
      if (r.decision === 'skipped') problems.push('The safety scan is off on this hub, so it cannot be checked.');
    } catch (e) { problems.push(`The safety scan did not run (${e.message}).`); }
  }
  return { ok: problems.length === 0, problems, scan: scanned, at: Date.now() };
}

/** One mod by id, or null. */
export function findMod(id, root = ROOT) {
  return listMods(root).find((m) => m.id === id) || null;
}

/** Every mod in the mods folder, by name. Never throws. */
export function listMods(root = ROOT) {
  try {
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
      try { return modFrom(JSON.parse(readFileSync(join(root, d.name, 'mod.json'), 'utf8')), d.name); } catch { return null; }
    }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  } catch { return []; }
}

/**
 * The rules of the mods switched on, for the smart model's turn (smart-context.js): each with the
 * tools it may use and the memory the person allowed it. A mod whose last gate failed is left out.
 * settingOf: (key) => string, from the hub's settings.
 */
export function modRules(settingOf, root = ROOT) {
  const say = { none: 'none of their memory', own: 'only notes it kept itself', allowed: 'their memory, as they allowed' };
  const on = listMods(root).filter((m) => !m.builtin && m.ready && m.rule && settingOf(`mod_on_${m.id}`) === 'true');
  const lines = [];
  for (const m of on) {
    let gate = null;
    try { gate = JSON.parse(settingOf(`mod_gate_${m.id}`) || 'null'); } catch {}
    if (!gate?.ok) continue;
    const mem = memoryFor(m.needs, settingOf(`mod_memory_${m.id}`));
    lines.push(`- ${m.name}: ${m.rule} (May use: ${m.needs.tools.join(', ') || 'no tools'}. May read: ${say[mem]}.)`);
  }
  return lines.length ? `Mods they turned on (follow each within what it may use and read; nothing with money):\n${lines.join('\n')}` : '';
}

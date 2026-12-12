// Show me how (board 1365, the owner Dec 10 and 11). When someone asks how to do something in ΠAN,
// the answer comes from the guide (service/public/guide, the same pages the app and the website show)
// and the phone points at the place: ΠAN's own screen opens there and the button is ringed
// (android ui/components/Pointer.kt). On anyone's phone it only points; nothing is tapped or changed
// for them. Android's own Settings pages still open with phone_config_page.
//
// The guide is split into its sections (each h2 with what follows it, the page's h1 for its first
// part) and found by meaning, not by words: every section is embedded once by the hub's embedder and
// kept in memory, keyed by the page files' change times, so an edited page is read again.

import { readFileSync, readdirSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

export const GUIDE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'guide');

// The places the phone can point at: data, the same ids as Pointer.SPOTS in the app.
export const SPOTS = {
  tab_home: 'the Home tab at the bottom (talk and the microphone)',
  tab_people: 'the People tab at the bottom (people, groups, messages, calls)',
  tab_memory: 'the Memory tab at the bottom (what ΠAN kept, by day, and search)',
  tab_settings: 'the Settings tab at the bottom',
  mic: 'the round microphone button on Home (tap to mute or unmute, hold to pick a listening mode)',
  add_person: 'Add a person, on the People tab (the owner\'s phone only)',
  my_code: 'Show my code, on the People tab (meet someone with ΠAN)',
  scan_code: 'Scan, on the People tab (scan someone\'s ΠAN code)',
  memory_search: 'the search box at the top of the Memory tab',
  memory_lock: 'the lock at the top of the Memory tab (locks Memory again)',
  settings_pan: 'the ΠAN card in Settings (smart model, the hub\'s models, machines; the owner\'s phone only)',
  settings_phone: 'the This phone card in Settings (its name, how it reaches ΠAN, voice and sounds, headphones)',
  settings_privacy: 'the Privacy card in Settings (what goes to the smart model, Incognito, the lock)',
  settings_mods: 'the Mods card in Settings (add-ons, the Data Dividend; the owner\'s phone only)',
  settings_about: 'the Updates and help card in Settings (new versions, send a report, the guide)',
  guide: 'the How to use ΠAN button inside Updates and help (the whole guide)',
};

/** The app build that knows show_screen (0.5.161). */
export const SHOW_MIN_CODE = 290;
export const SHOW_MIN_NAME = '0.5.161';

const strip = (h) => String(h)
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|li|tr|h\d|div)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

/** Pure: one page's sections, [{ page, title, text }]. */
export function sectionsOf(page, html) {
  const body = String(html).replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
  const h1 = strip((body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || page);
  const parts = body.split(/(?=<h2[^>]*>)/i);
  const out = [];
  for (const p of parts) {
    const h2 = p.match(/^<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const title = h2 ? `${h1}: ${strip(h2[1])}` : h1;
    const text = strip(h2 ? p.slice(h2[0].length) : p.replace(/<h1[^>]*>[\s\S]*?<\/h1>/i, ''));
    if (text.length >= 20) out.push({ page, title, text: text.slice(0, 1500) });
  }
  return out;
}

let _cache = null;   // { key, sections, vecs }

function guideFiles(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.html') && f !== 'index.html').sort();
}

/** Every section of the guide, embedded once (null vectors when the embedder is down). */
async function guideIndex({ dir = GUIDE_DIR, embed } = {}) {
  const files = guideFiles(dir);
  const key = files.map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`).join('|');
  if (_cache?.key === key && _cache.vecs) return _cache;
  const sections = files.flatMap((f) => sectionsOf(f.replace(/\.html$/, ''), readFileSync(join(dir, f), 'utf8')));
  let vecs = null;
  try {
    const doEmbed = embed || (async (texts) => (await import('./memory/embeddings.js')).embedBatch(texts, 60_000));
    const all = [];
    for (let i = 0; i < sections.length; i += 32) {
      const vs = await doEmbed(sections.slice(i, i + 32).map((s) => `${s.title}\n${s.text}`));
      if (!vs || vs.length !== Math.min(32, sections.length - i)) throw new Error('embedder gave nothing');
      all.push(...vs.map((v) => Array.from(v)));
    }
    vecs = all;
  } catch (e) { console.warn('[show-me-how] guide not embedded:', e.message); }
  _cache = { key, sections, vecs };
  return _cache;
}

/**
 * The guide sections closest in meaning to a question, best first: [{ page, title, text, score }].
 * Without the embedder, the page titles alone, so the model can still say where to look.
 */
export async function guideFind(question, { top = 2, dir, embed, vecOf, cosine } = {}) {
  const idx = await guideIndex({ dir, embed });
  const q = String(question || '').trim();
  const v = q && idx.vecs ? await (vecOf || (async (t) => (await import('./meaning-gate.js')).lineVector(t, 3000)))(q) : null;
  if (!v) return { sections: [], pages: [...new Set(idx.sections.map((s) => s.title.split(':')[0]))] };
  const cos = cosine || (await import('./memory/embeddings.js')).cosineSimilarity;
  const scored = idx.sections.map((s, i) => ({ ...s, score: Math.round(cos(v, idx.vecs[i]) * 1000) / 1000 }))
    .sort((a, b) => b.score - a.score).slice(0, top);
  console.log(`[show-me-how] guide for "${q.slice(0, 60)}": ${scored.map((s) => `${s.page} ${s.score}`).join(', ')}`);
  return { sections: scored };
}

/** For tests: forget the embedded guide. */
export function _resetGuide() { _cache = null; }

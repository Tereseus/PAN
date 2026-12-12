// What the smart model gets besides the talk (the owner, Dec 3: "start with 1"): it only had the
// date, the last lines and his line, so it did not know who he is, what he already told it or what
// his projects are, and asked about his Medallion it said the notes do not hold it.
//
// Blocks, in this order, each with a size limit:
//   who      his name and the standing facts about him (settings display_name, about_him)
//   sheet    the talk sheet (talk-sheet/: facts he gave, his corrections, the topic, his open question)
//   project  the notes of the project his line is about (projects.js projectTurn, focused)
//   place    the situation line the hub already builds (where his phone is, time of day)
//   memory   his own Claude's memory (owner-memory.js, Dec 5): the index and the notes closest to
//            his line, only on his own turns at level 'off'. The index tells his computers and his
//            projects; without it the smart model guessed his game was "on the ProDesk".
// By the scrub level (scrub-level.js): 'off' (his own Claude) sends them as they are; 'full' and
// 'names' send only the sheet's outside blocks and the situation, through the scrub, never his
// projects or who he is.
//
// No memory search hits (replay Dec 3, 88 of his lines judged blind by his own Claude: with them the
// new prompt lost 19 to 23; the hits brought old notes that had nothing to do with his line, and the
// search waited up to 300 ms before the smart model could start).
import { get } from './db.js';
import { scrubLevel } from './scrub-level.js';
import { sheetFor, render } from './talk-sheet/sheet.js';
import { ownerMemoryFor } from './owner-memory.js';
import { grantSearch, searchLine, turnRecord } from './memory-tool.js';
import { smartModel } from './smart-model-pick.js';
import { panToday } from './pan-today.js';

export const CONTEXT_LIMITS = { who: 300, memory: 16_500, sheet: 1200, project: 3500, place: 300 };

const setting = (key) => {
  try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value || '').replace(/^"|"$/g, '').trim(); } catch { return ''; }
};
const clip = (s, n) => { const t = String(s || '').replace(/[ \t]+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/** His name and the standing facts about him, or ''. */
export function whoHeIs() {
  const name = setting('display_name'), about = setting('about_him');
  return clip([name ? `His name is ${name}.` : '', about].filter(Boolean).join(' '), CONTEXT_LIMITS.who);
}

/** The talk sheet for this device as text; only its outside blocks unless open. */
export function sheetText(device, { open = false } = {}) {
  try { return clip(render(sheetFor(String(device || 'none')), { outside: !open }), CONTEXT_LIMITS.sheet); } catch { return ''; }
}

/**
 * Pure: the blocks as one text, in the fixed order, by the scrub level. Each part is already text.
 * { who, memory, sheet, project, place, level }
 */
export function assembleContext({ who = '', memory = '', sheet = '', project = '', place = '', level = 'full', search = '', today = '' } = {}) {
  const open = level === 'off';
  const out = [];
  if (open && who) out.push(`About him: ${clip(who, CONTEXT_LIMITS.who)}`);
  // What ΠAN does on this setup today (pan-today.js, board 1281): his own turns at level 'off'.
  if (open && today) out.push(today);
  if (open && memory) out.push(clipKeepLines(memory, CONTEXT_LIMITS.memory));
  if (sheet) out.push(`This talk so far, kept by ΠAN:\n${clip(sheet, CONTEXT_LIMITS.sheet)}`);
  if (open && project) out.push(`His project notes (answer from these when he asks about the project):\n${clip(project, CONTEXT_LIMITS.project)}`);
  if (place) out.push(clip(place, CONTEXT_LIMITS.place));
  // He lets his smart model search ΠAN's memory itself (memory-tool.js, board 1243): level 'off' only.
  if (open && search) out.push(search);
  return out.join('\n\n');
}

// The memory keeps its lines (an index reads as a list); only cut at the end.
const clipKeepLines = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/**
 * Pure: whether a turn may carry his memory: on his own devices (no person's) and not a voice the
 * hub took for someone else. An unsure voice counts as his, like the rest of his own turns at level
 * 'off' (who he is, his project notes): his phone sends no voice verdict on most typed and short lines.
 */
export const memoryTurn = (context = {}) => !context.person && context.voice_his !== false && context.wearer !== false;

/**
 * The whole extra context for one turn, by the hub's scrub level. line: what he said, for the memory
 * notes closest to it; owner: the turn is his own (memoryTurn above). His memory goes only
 * when both the level is 'off' and the turn is his. turn: the router's context for the turn, so the
 * key's tools act for it (smart-tools.js, board 1250).
 */
export async function smartContext({ device = '', project = '', place = '', line = '', owner = false, turn = null } = {}) {
  const level = scrubLevel();
  const open = level === 'off';
  const memory = open && owner ? await ownerMemoryFor(line) : '';
  // His own turn at level 'off': a key for this line, so the search tool answers it and nobody else's.
  // Only his Claude has the tool wired (smart-ready.js, llm.js); another smart model gets no such line.
  const search = open && owner && String(smartModel()).startsWith('anthropic:')
    ? searchLine(grantSearch(Date.now(), undefined, turnRecord({ device_id: device, ...(turn || {}) }, line))) : '';
  const today = open && owner ? await panToday().catch(() => '') : '';
  const ctx = assembleContext({ today, who: open ? whoHeIs() : '', memory, sheet: sheetText(device, { open }), project: open ? project : '', place, level, search });
  // Mods switched on behind the gate (mods.js, board 1133): their rules ride with every turn.
  let mods = '';
  try {
    const { modRules } = await import('./mods.js');
    const { get } = await import('./db.js');
    mods = modRules((k) => { try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': k })?.value ?? '').replace(/^"|"$/g, '').trim(); } catch { return ''; } });
  } catch (e) { console.warn('[smart-context] mods:', e.message); }
  // What he did on his phone in the last minutes (phone-trail.js, board 1395): his own turn, open level only.
  let trail = '';
  if (open && owner) try { const { trailBlock } = await import('./phone-trail.js'); trail = trailBlock(); } catch {}
  // The whole recent talk (recent-talk.js, board 1397): his own turn, open level only.
  let talk = '';
  if (open && owner) try { const { talkBlock } = await import('./recent-talk.js'); talk = talkBlock({ device }); } catch {}
  return [ctx, talk, trail, mods].filter(Boolean).join('\n\n');
}

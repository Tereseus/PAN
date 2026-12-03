// The move ΠAN makes on his line (board 1206), picked by meaning, never by words: the line's
// embedding against made-up example lines for each move in 15 languages and slang
// (moves-labels.json, F:/pan-finetune/talksheet/gen_moves.py). When the nearest move does not win
// clearly, the small model's one command line decides (Rasa CALM's shape: the model writes
// commands, plain code applies them; docs/research/conversation-programs.md).

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readFileSync } from 'fs';
import { labelSet } from '../meaning-gate.js';
import { EMBED_MODEL } from '../memory/embeddings.js';

const HERE = dirname(fileURLToPath(import.meta.url));

// What his line asks of ΠAN. CALM's repair list, in everyday words.
export const MOVES = ['answer', 'fix_my_mistake', 'clarify', 'look_up', 'smart_model', 'stay_quiet', 'repeat', 'back_to_topic'];

const LABELS = join(HERE, 'moves-labels.json');
export const MOVE_SET = existsSync(LABELS) ? labelSet('talk-move', LABELS, Object.fromEntries(MOVES.map((m) => [m, m]))) : null;

export const prepareMoves = () => (MOVE_SET ? MOVE_SET.prepare() : Promise.resolve(false));

// The move read with ΠAN's last line (fix 1, Dec 3): "you got it wrong", "say that again", "what?"
// and "back to the boat plan" are about ΠAN's last reply, which his line alone does not show. A
// small linear reader over the hub embedder (move-reader.json), trained on made-up labels only:
// pairs of ΠAN's line and his (move-pairs.json, F:/pan-finetune/talksheet/gen_pairs.py) and single
// lines (moves-labels.json), F:/pan-finetune/talksheet/train_reader.mjs. Features: his line, his line
// times ΠAN's line and his line minus ΠAN's line (each normalised; zero when ΠAN said nothing yet).
// Embedding the two lines as one text lost to his line alone (24% against 56% on held-out pairs):
// the subject of ΠAN's line drowned the move. See docs/TALK-SHEET-PLAN.md, fix 1.
/** Pure: the text a pair is shown as (benches, the command prompt). */
export const pairText = (pan, his) => `PAN: ${String(pan || '').replace(/\s+/g, ' ').trim()}\nHe: ${String(his || '').replace(/\s+/g, ' ').trim()}`;
const READER_FILE = join(HERE, 'move-reader.json');
let _reader;
/** The reader's weights, or null (no file, or trained on another embedder). */
export function moveReader() {
  if (_reader !== undefined) return _reader;
  _reader = null;
  try {
    const r = JSON.parse(readFileSync(READER_FILE, 'utf8'));
    if (r.embed_model === EMBED_MODEL && Array.isArray(r.W) && r.W.length === r.moves.length) _reader = r;
    else console.log(`[talk-sheet] move reader trained on ${r.embed_model}, the embedder is ${EMBED_MODEL}: the line alone decides`);
  } catch {}
  return _reader;
}
const unit = (v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map((x) => x / n); };
/** Pure: the reader's features from his line's vector and ΠAN's last line's (or null). */
export function readerFeatures(his, pan) {
  const h = Array.from(his);
  if (!pan) return [...h, ...h.map(() => 0), ...h.map(() => 0)];
  return [...h, ...unit(h.map((v, k) => v * pan[k])), ...unit(h.map((v, k) => v - pan[k]))];
}
/** Pure: the moves with their odds, best first. */
export function readerScores(reader, his, pan) {
  const x = readerFeatures(his, pan);
  if (!reader || x.length !== reader.dim) return null;
  const z = reader.W.map((w, c) => { let s = reader.b[c]; for (let k = 0; k < x.length; k++) s += w[k] * x[k]; return s; });
  const m = Math.max(...z); const ex = z.map((v) => Math.exp(v - m)); const S = ex.reduce((a, v) => a + v, 0);
  return reader.moves.map((cls, c) => ({ cls, s: ex[c] / S })).sort((a, b) => b.s - a.s);
}

// The nearest move is sure when it beats the next one by `over`; else the command line decides.
// Held-out bench, Dec 3 (480 made-up lines, 15 languages, evals/talk-sheet/moves_bench.mjs): the
// nearest move is right on 49% of all lines (8 moves; most mix-ups are between moves that are about
// ΠAN's last reply, which the line alone does not tell apart); at 0.03, 41% are sure and 71% of
// those right; at 0.05, 26% and 77%.
export const MOVE_BAR = { over: 0.03 };
// The reader's move is sure when its odds beat the next move's by `over`. Held-out bench, Dec 3
// (evals/talk-sheet/reader_bench.mjs): 247 made-up pairs, right 78% (his line alone against the
// labels 56%, the two lines as one text 24%); at 0.5, 47% are sure and 97% of those right, and of the
// sure fix, repeat and back moves 54 of 56. 480 made-up lines with no line from ΠAN: right 70% (the
// labels alone 49%); at 0.5, 24% sure, 97% of those right. Greek is the weakest (59% and 46%).
export const READER_BAR = { over: 0.5 };

/** Pure: the move from the class scores (best first). sure = it wins clearly. */
export function moveFromScores(classes, bar = MOVE_BAR) {
  const top = classes?.[0];
  if (!top) return { move: '', sure: false, s: 0, margin: 0 };
  const next = classes[1]?.s ?? 0;
  const margin = top.s - next;
  return { move: top.cls, sure: margin >= bar.over, s: top.s, margin };
}

/**
 * Pure: the small model's command line, e.g.
 *   MOVE fix_my_mistake; TOPIC bike chain slipping; FACT his bike is a single speed; QUESTION why the chain slips on climbs
 * Commands may come on one line split by ';' or on several lines. A move name not in MOVES is
 * ignored. This reads the model's own format, not his words.
 */
export function parseCommand(out) {
  const r = { move: '', topic: '', facts: [], question: '' };
  const parts = String(out || '').replace(/```\w*|```/g, '').split(/[;\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    const m = p.replace(/^commands?\s*:\s*/i, '').match(/^(MOVE|TOPIC|FACT|QUESTION)\s*[:=]?\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toUpperCase(), val = m[2].trim().replace(/^["']|["']$/g, '');
    if (!val || /^(none|n\/a|-)$/i.test(val)) continue;
    if (key === 'MOVE') { const mv = val.toLowerCase().replace(/\s+/g, '_'); if (!r.move && MOVES.includes(mv)) r.move = mv; }
    else if (key === 'TOPIC') r.topic = r.topic || val;
    else if (key === 'FACT') r.facts.push(val);
    else if (key === 'QUESTION') r.question = r.question || val;
  }
  return r;
}

/** The small model's prompt for the command line: the sheet, the last lines, his newest line. */
export function commandPrompt(sheetBlock, history, line) {
  return [
    'You keep the notes of a spoken conversation for a voice assistant called PAN. Read the notes, the talk and his newest line. Write ONE line of commands and nothing else, in this form:',
    'MOVE <move>; TOPIC <the topic in a few words>; FACT <something he said that is true about him or his situation>; QUESTION <his open question in plain words>',
    `<move> is one of: answer (everyday talk you can answer), fix_my_mistake (he says you got it wrong or missed what he said), clarify (his line is too unclear to act on), look_up (he wants something current: weather, news, prices, times), smart_model (it needs real knowledge or careful thought), stay_quiet (he is not talking to you), repeat (he wants your last answer again), back_to_topic (he goes back to an earlier topic).`,
    'FACT may come more than once or not at all: only what HE said about himself, his things or his situation in this talk, never your own guesses. Leave QUESTION out when he has none. Write TOPIC, FACT and QUESTION in his language.',
    'You do NOT reply to him. You only write the command line. Two made-up examples:',
    'The talk:\nYou: my bike chain keeps slipping when I climb\nPAN: Try a new cassette.\nHis newest line: "it is a single speed, there is no cassette"\nCommands: MOVE fix_my_mistake; TOPIC bike chain slipping; FACT his bike is a single speed; FACT the chain slips when he climbs; QUESTION why the chain slips on climbs',
    'The talk:\nYou: what should I cook tonight\nPAN: Maybe a pasta?\nHis newest line: "can you say that again"\nCommands: MOVE repeat; TOPIC dinner tonight',
    sheetBlock ? `Notes so far:\n${sheetBlock}` : '',
    history ? `The talk:\n${history}` : 'The talk: (nothing before)',
    `His newest line: "${String(line || '').replace(/"/g, "'")}"`,
    'Commands:',
  ].filter(Boolean).join('\n\n');
}

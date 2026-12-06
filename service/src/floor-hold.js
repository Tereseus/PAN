// Holding the floor (board 1226, the owner Dec 4 2026). In a talk on his phone he asked ΠAN to keep
// listening until he said he was done, and it still answered each pause ("Okay, I'm listening",
// "Sure, take your time"), six turns in a row, while he tried to lay out a long thought.
//
// The model decides, never a word list. The reply prompts (reply-size.js WAIT) let the model answer
// with only [WAIT] when he asks it not to answer yet; the hub then holds the floor for that device:
// every line he says is kept and nothing is said, and each new line goes to the model with all the
// kept lines (smart-more.js RULES.HOLD). The model answers it all as one when he says he is done or
// asks for the answer, and [WAIT] again otherwise.
//
// Kept per device. A hold nobody ends drops after HOLD_IDLE_MS with no new line.

export const WAIT_TAG = '[WAIT]';
export const HOLD_IDLE_MS = 10 * 60_000;
const MAX_CHARS = 12_000;

const states = new Map();   // device -> { pieces: [text], at, started }

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const key = (device) => device || 'default';

/** The hold for this device, or null (dropped when idle too long). */
function live(device, now = Date.now()) {
  const st = states.get(key(device));
  if (st && now - st.at > HOLD_IDLE_MS) { states.delete(key(device)); return null; }
  return st || null;
}

/** Whether ΠAN is holding the floor for him on this device. */
export const holding = (device, now = Date.now()) => !!live(device, now);

/** Start holding, with the line that asked for it as the first piece. */
export function start(device, line = '', now = Date.now()) {
  const st = { pieces: [], at: now, started: now };
  states.set(key(device), st);
  add(st, line);
  return st.pieces.length;
}

function add(st, text) {
  const t = String(text || '').trim();
  if (!t) return;
  const last = st.pieces[st.pieces.length - 1];
  // The phone joins a line onto the one before when ΠAN stayed quiet (carry_on): the joined line
  // holds the kept piece, so it replaces it.
  if (last && norm(t).startsWith(norm(last))) st.pieces[st.pieces.length - 1] = t;
  else if (!st.pieces.some((p) => norm(p) === norm(t))) st.pieces.push(t);
  while (st.pieces.join(' ').length > MAX_CHARS && st.pieces.length > 1) st.pieces.shift();
}

/** Keep one more line; returns everything kept, in order, as one text. */
export function keep(device, text, now = Date.now()) {
  const st = live(device, now) || { pieces: [], at: now, started: now };
  states.set(key(device), st);
  add(st, text);
  st.at = now;
  return st.pieces.join(' ').replace(/\s+/g, ' ').trim();
}

/** How many lines are kept. */
export const count = (device, now = Date.now()) => live(device, now)?.pieces.length || 0;

/** Stop holding (he is done, or the answer was given). */
export function release(device) { states.delete(key(device)); }

/**
 * Whether a reply's first characters are the wait tag. null while too few have come to tell.
 * Pure. "[WAIT]" in any case, with or without spaces inside the brackets.
 */
export function isWait(head) {
  const t = String(head || '').replace(/^[\s"]+/, '');
  if (!t) return null;
  if (t[0] !== '[') return false;
  const close = t.indexOf(']');
  if (close < 0) return t.length < 12 ? null : false;
  return t.slice(1, close).trim().toUpperCase() === 'WAIT';
}

/**
 * Pure: his newest held line for the HOLD rule, and how the phone heard it end (board 1252). The
 * model judges from it whether the wait is over; the phone's turn detector says whether the line
 * broke off (app 0.4.55+ `unfinished`), and nothing is said when it is not known (typed lines).
 */
export function holdNewest(text, kept = 1, unfinished = undefined) {
  if (kept <= 1) return unfinished === true ? 'His phone heard that line break off mid-sentence.' : '';
  const t = String(text || '').replace(/"/g, "'").trim();
  const how = unfinished === true ? ' His phone heard it break off mid-sentence.'
    : unfinished === false ? ' His phone heard it end, not break off.' : '';
  return `His newest line, the last of those: "${t}"${how}`;
}

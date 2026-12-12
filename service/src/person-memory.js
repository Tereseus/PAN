// Each person on a ΠAN has a memory of their own (board 1084, the owner Nov 26: "save it").
//
// A person's turn (router.js personTurn) used to store nothing. Now each line they say to ΠAN and
// ΠAN's answer go into their own database (people.js scopeFor: pan.person-<id>.db, encrypted like
// the owner's, nothing in the owner's), and a later line of theirs gets back the older lines of
// theirs that share its words. Only their own: the owner's memory never reaches a person's prompt
// and a person's never reaches the owner's or another person's. Test turns store nothing.
// What is kept per line: when, what they said, what ΠAN answered (both clipped to 400 letters).

import { scopeFor } from './people.js';

const KEEP = 2000;          // lines kept per person, oldest go first
const RECALL = 6;           // older lines at most in a prompt
const CLIP = 400;
const STOP = new Set(('the and that this with have what when where which your you are was were for from they them there '
  + 'about would could should will just like know think want need does did can not but its it\'s i\'m dont don\'t '
  + 'pan tell said say been into over some more very much also then than here what\'s how why who').split(' '));

/** Pure: the words a line is searched by (four letters or more, common words left out). */
export function wordsOf(text) {
  return [...new Set(String(text || '').toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w)))].slice(0, 12);
}

/** Pure: the older lines worth giving back, best first: most shared words, then newest. */
export function pickRecall(rows, text, { max = RECALL, skipNewest = 0 } = {}) {
  const want = wordsOf(text);
  if (!want.length) return [];
  const older = rows.slice(skipNewest);
  return older.map((r) => {
    const have = new Set(wordsOf(`${r.said} ${r.reply}`));
    return { r, n: want.filter((w) => have.has(w)).length };
  }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || b.r.id - a.r.id).slice(0, max).map((x) => x.r);
}

/** Pure: the prompt block for those lines, or ''. */
export function recallBlock(rows, name = '') {
  if (!rows.length) return '';
  const who = String(name || 'This person').trim() || 'This person';
  return [`What ${who} said to you before (their own words, older talk):`,
    ...rows.map((r) => `[${String(r.at).slice(0, 10)}] ${who}: ${r.said}${r.reply ? ` | You: ${r.reply}` : ''}`)].join('\n');
}

async function dbFor(person) {
  const scope = scopeFor(person);
  if (!scope) return null;   // the owner: his own memory path, not this
  const { getDb } = await import('./db-registry.js');
  const db = getDb(scope);
  db.exec(`CREATE TABLE IF NOT EXISTS person_talk (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    device_id TEXT, said TEXT NOT NULL, reply TEXT)`);
  return db;
}

/** After a person's turn: their line and ΠAN's answer into their own memory. */
export async function rememberPersonTurn(person, said, reply, { device = null } = {}) {
  const s = String(said || '').trim();
  if (!s) return false;
  try {
    const db = await dbFor(person);
    if (!db) return false;
    db.prepare('INSERT INTO person_talk (device_id, said, reply) VALUES (?, ?, ?)').run(device, s.slice(0, CLIP), String(reply || '').trim().slice(0, CLIP));
    db.prepare(`DELETE FROM person_talk WHERE id <= (SELECT id FROM person_talk ORDER BY id DESC LIMIT 1 OFFSET ${KEEP})`).run();
    return true;
  } catch (e) { console.warn('[person-memory] not kept:', e.message); return false; }
}

/** Before a person's turn: the block of their own older lines that share this line's words, or ''. */
export async function personRecall(person, text, { skipNewest = 0 } = {}) {
  try {
    const db = await dbFor(person);
    if (!db) return '';
    const rows = db.prepare('SELECT id, at, said, reply FROM person_talk ORDER BY id DESC LIMIT 400').all();
    return recallBlock(pickRecall(rows, text, { skipNewest }), person?.display_name);
  } catch (e) { console.warn('[person-memory] recall failed:', e.message); return ''; }
}

/** Everything a person's memory holds, for their own Memory screen or for removing them. */
export async function personTalk(person, limit = 200) {
  const db = await dbFor(person);
  return db ? db.prepare('SELECT id, at, device_id, said, reply FROM person_talk ORDER BY id DESC LIMIT ?').all(Math.min(1000, limit)) : [];
}

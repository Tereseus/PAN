// known-people.js — the people he talks with on his other apps, their accounts and their messages
// (board 1368, the owner Dec 10).
//
// The owner: a friend writes on Discord as "Night Owl" and his name is Alex. Each person in People
// should hold all their accounts and the names they go by, and their messages should show under them,
// so ΠAN knows Discord's "Night Owl" is Alex, and a tap on Alex shows what he wrote, wherever he wrote it.
//
// Not the people ON his hub (users, person-messages.js): these are everyone else he talks with, who
// need no ΠAN. Three tables in his own database:
//   known_people    one row a person: the name he uses, the other names they go by, a note.
//   known_accounts  one row an account seen on an app (app package + the name the app shows). Made the
//                   first time a message comes from it (messages-in.js), linked to a person when he says
//                   who it is. One person, many accounts; an account belongs to one person or nobody.
//   messages_in     every message from his other apps, kept for good (the events table keeps them too,
//                   for Memory and search), with the judgement of whether it mattered (messages-in.js).
// A person's messages are the messages of their accounts. Shown by default: only the ones that mattered
// (the owner's 1368 question: a whole box or only what Intuition picked); all of them on request.
//
// Every function takes the database (better-sqlite3), so the tests run on one in memory.

const now = () => Date.now();
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const json = (v, d) => { try { const x = JSON.parse(v); return x ?? d; } catch { return d; } };

export function ensureKnownPeople(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS known_people (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      names TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS known_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app TEXT NOT NULL,
      app_name TEXT NOT NULL,
      handle TEXT NOT NULL,
      person_id INTEGER REFERENCES known_people(id) ON DELETE SET NULL,
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      UNIQUE (app, handle)
    );
    CREATE TABLE IF NOT EXISTS messages_in (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER REFERENCES known_accounts(id),
      app TEXT NOT NULL,
      app_name TEXT NOT NULL,
      conversation TEXT NOT NULL DEFAULT '',
      sender TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      grp INTEGER NOT NULL DEFAULT 0,
      device TEXT,
      about TEXT,
      project TEXT,
      why TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_messages_in_account ON messages_in(account_id, at);
    CREATE INDEX IF NOT EXISTS idx_messages_in_at ON messages_in(at);
  `);
}

// ── Messages and the accounts they come from ─────────────────────────────────────────────────

/**
 * Keeps new messages (messages-in.js takeMessages' output) and notes each sender as an account.
 * Sets m.row (the messages_in id) and m.account on each. A message with no sender gets no account.
 */
export function keepMessages(db, list) {
  const upsert = db.prepare(`INSERT INTO known_accounts (app, app_name, handle, first_at, last_at, count) VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(app, handle) DO UPDATE SET last_at = MAX(last_at, excluded.last_at), count = count + 1, app_name = excluded.app_name`);
  const accountOf = db.prepare('SELECT id, person_id FROM known_accounts WHERE app = ? AND handle = ?');
  const add = db.prepare(`INSERT INTO messages_in (account_id, app, app_name, conversation, sender, text, at, grp, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (const m of list) {
      const handle = str(m.sender, 120);
      let acc = null;
      if (handle) {
        upsert.run(m.app, m.app_name, handle, m.at, m.at);
        acc = accountOf.get(m.app, handle);
      }
      m.account = acc?.id ?? null;
      m.person = acc?.person_id ?? null;
      m.row = Number(add.run(m.account, m.app, m.app_name, m.conversation || '', handle, m.text, m.at, m.group ? 1 : 0, m.device || null).lastInsertRowid);
    }
  })();
  return list;
}

/** Writes the judgement (messages-in.js judgeLater) on the kept rows. */
export function keepJudged(db, list, j) {
  const set = db.prepare('UPDATE messages_in SET about = ?, project = ?, why = ? WHERE id = ?');
  for (const m of list) if (m.row) set.run(j?.about || 'unknown', j?.project || null, j?.why || '', m.row);
}

// ── People ───────────────────────────────────────────────────────────────────────────────────

function personRow(db, p) {
  const accounts = db.prepare('SELECT id, app, app_name, handle, last_at, count FROM known_accounts WHERE person_id = ? ORDER BY last_at DESC').all(p.id);
  const last = db.prepare(`SELECT m.text, m.at, m.app_name, m.about FROM messages_in m JOIN known_accounts a ON a.id = m.account_id
    WHERE a.person_id = ? ORDER BY m.at DESC LIMIT 1`).get(p.id);
  const picks = db.prepare(`SELECT COUNT(*) AS n FROM messages_in m JOIN known_accounts a ON a.id = m.account_id
    WHERE a.person_id = ? AND m.about IN ('work', 'friend', 'life') AND m.at > ?`).get(p.id, now() - 7 * 86400_000).n;
  return { id: p.id, name: p.name, names: json(p.names, []), note: p.note, accounts, last: last || null, picks_week: picks };
}

/** Everyone he talks with, the one written to last first, and the accounts nobody is linked to yet. */
export function knownPeople(db, { unlinked = 30 } = {}) {
  const people = db.prepare('SELECT * FROM known_people').all().map((p) => personRow(db, p))
    .sort((a, b) => (b.last?.at || b.accounts[0]?.last_at || 0) - (a.last?.at || a.accounts[0]?.last_at || 0));
  const loose = db.prepare(`SELECT a.id, a.app, a.app_name, a.handle, a.last_at, a.count,
      (SELECT text FROM messages_in WHERE account_id = a.id ORDER BY at DESC LIMIT 1) AS last_text,
      (SELECT about FROM messages_in WHERE account_id = a.id ORDER BY at DESC LIMIT 1) AS last_about
    FROM known_accounts a WHERE a.person_id IS NULL ORDER BY a.last_at DESC LIMIT ?`).all(unlinked);
  return { people, unlinked: loose };
}

export function addPerson(db, { name, names = [], note = '' } = {}) {
  const n = str(name, 80);
  if (!n) return { ok: false, reason: 'name' };
  const t = now();
  const id = Number(db.prepare('INSERT INTO known_people (name, names, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(n, JSON.stringify(cleanNames(names, n)), str(note, 500), t, t).lastInsertRowid);
  return { ok: true, id };
}

function cleanNames(names, main) {
  const out = [];
  for (const x of Array.isArray(names) ? names : []) {
    const v = str(x, 80);
    if (v && v.toLowerCase() !== String(main).toLowerCase() && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, 20);
}

export function changePerson(db, id, { name, names, note } = {}) {
  const p = db.prepare('SELECT * FROM known_people WHERE id = ?').get(Number(id));
  if (!p) return { ok: false, reason: 'nobody' };
  const n = name !== undefined ? str(name, 80) : p.name;
  if (!n) return { ok: false, reason: 'name' };
  const ns = names !== undefined ? cleanNames(names, n) : cleanNames(json(p.names, []), n);
  db.prepare('UPDATE known_people SET name = ?, names = ?, note = ?, updated_at = ? WHERE id = ?')
    .run(n, JSON.stringify(ns), note !== undefined ? str(note, 500) : p.note, now(), p.id);
  return { ok: true, person: personRow(db, db.prepare('SELECT * FROM known_people WHERE id = ?').get(p.id)) };
}

/** Removes a person; their accounts stay, linked to nobody, and so do the messages. */
export function removePerson(db, id) {
  db.prepare('UPDATE known_accounts SET person_id = NULL WHERE person_id = ?').run(Number(id));
  return { ok: db.prepare('DELETE FROM known_people WHERE id = ?').run(Number(id)).changes > 0 };
}

/**
 * Says whose an account is: { person } an existing person, { name } a new person by that name (the
 * account's own name becomes one of the names they go by), or { person: null } nobody.
 */
export function linkAccount(db, accountId, { person, name } = {}) {
  const a = db.prepare('SELECT * FROM known_accounts WHERE id = ?').get(Number(accountId));
  if (!a) return { ok: false, reason: 'account' };
  let pid = null;
  if (name !== undefined && name !== null) {
    const made = addPerson(db, { name, names: [a.handle] });
    if (!made.ok) return made;
    pid = made.id;
  } else if (person !== null && person !== undefined) {
    const p = db.prepare('SELECT id, name, names FROM known_people WHERE id = ?').get(Number(person));
    if (!p) return { ok: false, reason: 'nobody' };
    pid = p.id;
    // The account's name is one more name they go by ("Night Owl" for Alex).
    const ns = cleanNames([...json(p.names, []), a.handle], p.name);
    db.prepare('UPDATE known_people SET names = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(ns), now(), p.id);
  }
  db.prepare('UPDATE known_accounts SET person_id = ? WHERE id = ?').run(pid, a.id);
  return { ok: true, account: a.id, person: pid };
}

/**
 * A person's messages, newest first, from all their accounts. picks (the default): only the ones judged
 * to matter (work, friend, life); all: every one. before: an id, for the next page.
 */
export function personMessages(db, id, { all = false, before = 0, limit = 50 } = {}) {
  const p = db.prepare('SELECT * FROM known_people WHERE id = ?').get(Number(id));
  if (!p) return null;
  const rows = db.prepare(`SELECT m.id, m.app_name, m.conversation, m.sender, m.text, m.at, m.grp, m.about, m.project, m.why
    FROM messages_in m JOIN known_accounts a ON a.id = m.account_id
    WHERE a.person_id = ? ${all ? '' : "AND m.about IN ('work', 'friend', 'life')"} ${before ? 'AND m.id < ?' : ''}
    ORDER BY m.at DESC, m.id DESC LIMIT ?`).all(...[p.id, ...(before ? [Number(before)] : []), Math.min(Number(limit) || 50, 200)]);
  const hidden = all ? 0 : db.prepare(`SELECT COUNT(*) AS n FROM messages_in m JOIN known_accounts a ON a.id = m.account_id
    WHERE a.person_id = ? AND (m.about IS NULL OR m.about NOT IN ('work', 'friend', 'life'))`).get(p.id).n;
  return { person: personRow(db, p), messages: rows.map((r) => ({ ...r, group: !!r.grp })), hidden };
}

/** Pure: who a name means among his known people: the name or one of the names they go by, case blind. */
export function personByName(people, name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  return people.find((p) => p.name.toLowerCase() === n || (p.names || []).some((x) => x.toLowerCase() === n)) || null;
}

// One talk across a person's devices (board 1269, the owner Dec 6 2026, in the car: the phone app
// and the car's screen showed different chats; it is one conversation with ΠAN, so every device of
// the same person shows the same talk).
//
// Every finished voice turn is noted here (routes/api.js /query/stream, at its done event): which
// device, his line, what ΠAN said. A device asks for what it has not seen with its regular ask for
// notes (GET /api/v1/slack/pending?talk_since=<cursor>) and gets the turns of the current talk after
// that cursor, its own turns marked own. The app adds the other devices' turns to its Home and to the
// history it sends with each turn, and fills in a reply of its own that never reached it (board 1268:
// the car's reply stream stayed open, so the car never wrote the reply down).
//
// The talk is the same half hour rule the phones use (TALK_GAP_MS), across all devices: the turns
// after the last half hour of quiet, while the newest is under half an hour old. A person's device
// sees only that person's turns (owner = 1, a person by their id). Kept in the hub's database
// (talk_turns, a day), so a Craft swap loses nothing. Not for benches, test devices or "don't
// remember" (the caller leaves those out).

export const TALK_GAP_MS = 30 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const RING = 200;            // turns kept in memory per person
const MAX_SEND = 40;         // turns one answer carries at most (the newest)

const rings = new Map();     // person -> [{ id, at, device, from, turn, his, said }]
let store = null;            // { run, all, insert } (db.js), or a test's own
let loading = null;

/** Tests: use this store instead of the database (null = in memory only). */
export function _useStore(s) { store = s; loading = Promise.resolve(); rings.clear(); }

function ensureTable(s) {
  s.run(`CREATE TABLE IF NOT EXISTS talk_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT, person INTEGER NOT NULL, at INTEGER NOT NULL,
    device TEXT, src TEXT, turn TEXT, his TEXT, said TEXT)`);
  s.run('CREATE INDEX IF NOT EXISTS talk_turns_person ON talk_turns(person, id)');
}

function load() {
  if (loading) return loading;
  loading = import('./db.js').then((db) => {
    store = { run: db.run, all: db.all, insert: db.insert };
    ensureTable(store);
    store.run('DELETE FROM talk_turns WHERE at < :t', { ':t': Date.now() - KEEP_MS });
    const rows = store.all('SELECT * FROM talk_turns ORDER BY id');
    for (const r of rows) push(Number(r.person), { id: Number(r.id), at: Number(r.at), device: r.device || '', from: r.src || '', turn: r.turn || '', his: r.his || '', said: r.said || '' });
  }).catch((e) => { console.warn('[talk-sync] no database:', e.message); store = null; });
  return loading;
}

function push(person, t) {
  const list = rings.get(person) || [];
  list.push(t);
  while (list.length > RING) list.shift();
  rings.set(person, list);
}

let memId = 0;

/**
 * A device's name as his other devices show it: "the car" for a car's own screen, otherwise its id in
 * words ("pixel-10-pro" -> "Pixel 10 Pro"). A person's device keys are PAN Link ids: "your other device".
 */
export function deviceLabel(device, { car = false } = {}) {
  if (car) return 'the car';
  const d = String(device || '').trim();
  if (!d || /^person\d+-/.test(d)) return 'your other device';
  return d.split(/[-_\s]+/).filter(Boolean).map((w) => (/^\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
}

/**
 * Note a finished turn. person: 1 for the owner, else the person's id. said: what ΠAN said out loud
 * ('' when it kept quiet). his '' with said: words ΠAN said outside a turn (a thread's answer, a
 * spoken note; board 1313). Never throws; the database write happens when it is ready.
 */
export function noteTalkTurn({ person = 1, device, from, turn, his, said = '', at = Date.now() } = {}) {
  try {
    const h = String(his || '').trim();
    const s = String(said || '').trim();
    if ((!h && !s) || !device) return;
    const p = Number(person) || 1;
    const row = { at, device: String(device).slice(0, 120), from: String(from || deviceLabel(device)).slice(0, 60),
      turn: String(turn || '').slice(0, 60), his: h.slice(0, 2000), said: String(said || '').trim().slice(0, 4000) };
    const keep = () => {
      let id = 0;
      if (store) {
        try {
          id = Number(store.insert(`INSERT INTO talk_turns (person, at, device, src, turn, his, said) VALUES (:p, :at, :d, :f, :t, :h, :s)`,
            { ':p': p, ':at': row.at, ':d': row.device, ':f': row.from, ':t': row.turn, ':h': row.his, ':s': row.said }));
        } catch (e) { console.warn('[talk-sync] not kept:', e.message); }
      }
      if (!id) id = Math.max(memId, ...(rings.get(p) || []).map((x) => x.id)) + 1;
      memId = Math.max(memId, id);
      push(p, { id, ...row });
    };
    if (store || loading) (loading || Promise.resolve()).then(keep);
    else load().then(keep);
  } catch (e) { console.warn('[talk-sync] skipped:', e.message); }
}

/**
 * Pure: the turns of the current talk, oldest first. A talk is the run of turns with no half hour of
 * quiet between them, and it is over when its newest turn is half an hour old.
 */
export function currentTalk(turns, now = Date.now(), gapMs = TALK_GAP_MS) {
  const list = [...(turns || [])].sort((a, b) => a.at - b.at || a.id - b.id);
  if (!list.length || now - list[list.length - 1].at > gapMs) return [];
  let start = list.length - 1;
  while (start > 0 && list[start].at - list[start - 1].at <= gapMs) start--;
  return list.slice(start);
}

/**
 * What a device has not seen: { cursor, turns }. cursor is the person's newest turn id (the device
 * sends it back next time); turns are the current talk's turns after since, at most MAX_SEND (the
 * newest), each with own = this device said it.
 */
export function talkFor(turns, { since = 0, device = '', now = Date.now() } = {}) {
  const all = turns || [];
  const cursor = all.reduce((m, t) => Math.max(m, t.id), Number(since) || 0);
  const fresh = currentTalk(all, now).filter((t) => t.id > (Number(since) || 0)).slice(-MAX_SEND);
  return { cursor, turns: fresh.map((t) => ({ id: t.id, at: t.at, turn: t.turn, his: t.his, said: t.said, from: t.from, own: t.device === device })) };
}

/** The talk for one person's device (GET /slack/pending). Before the database is read: nothing yet. */
export function talkSince({ person = 1, since = 0, device = '', now = Date.now() } = {}) {
  if (!store && !loading) load();
  return talkFor(rings.get(Number(person) || 1) || [], { since, device, now });
}

/** For tests: everything off. */
/** Memory delete (board 1285): these turns go from every device's talk and from the table. */
export function forgetTalkTurns(turnIds = []) {
  const gone = new Set((turnIds || []).map(String).filter(Boolean));
  if (!gone.size) return 0;
  let n = 0;
  for (const [person, list] of rings) {
    const kept = list.filter((t) => !gone.has(String(t.turn || '')));
    n += list.length - kept.length;
    rings.set(person, kept);
  }
  try { for (const t of gone) store?.run('DELETE FROM talk_turns WHERE turn = :t', { ':t': t }); } catch {}
  return n;
}

export function _reset() { rings.clear(); memId = 0; }

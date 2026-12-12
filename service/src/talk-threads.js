// Talk threads (board 1143, the owner Nov 29): every topic in a talk is a small thread of its own,
// kept on the hub, so "back to the boat name" brings that whole topic back, however long ago it was.
// The phone sends only its last 40 lines (20 exchanges), and in a real conversation (about nine
// topics a call, about twelve turns each, Switchboard) that is the current topic and the one before.
//
// A thread: a name, ΠAN's own words there (the first sentence of each reply, kept by code), what was
// left open, when it started and was last talked about, pointers to its lines (the RouterCommand
// event ids, never copies of the words) and one vector (the mean of its exchanges' vectors).
//
// Where a topic ends is read by rules first (intuition/conversation.js stems: his new line shares no
// word with the topic's last lines), then the vector: an exchange close in meaning to the thread
// stays in it. All vector work runs in the background after the reply, never on the turn; the only
// cost on a turn is finding a thread, and only for a line that reaches back (reachesBack).
//
// His threads are kept in the table talk_threads (main database, per org). Bench turns (a device
// id ending -bench) keep theirs in memory, per device, and never touch his tables.

import { run, all, insert, get } from './db.js';
import { recordTiming } from './voice-timing.js';
import { embedBatch, cosineSimilarity, toBlob, fromBlob } from './memory/embeddings.js';
import { contentStems, topicLabel } from './intuition/conversation.js';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { labelSet, lineVector } from './meaning-gate.js';
import { classScores } from './project-focus.js';

const GAP_MS = 30 * 60_000;      // a talk that went quiet this long starts a new thread
const SAME_COS = Number(process.env.TT_SAME ?? 0.5);           // an exchange this close to the thread's mean stays in it
const RECENT_LINES = 6;          // the thread's last lines whose words a new line is checked against
const LOCAL_EX = Number(process.env.TT_LOCAL ?? 3); // the last exchanges a new one is compared with
const FIND_MIN = 0.5;            // below this no thread is close enough to bring back
const W_MEAN = Number(process.env.TT_W_MEAN ?? 0.4);   // the thread as a whole vs its closest exchange
const W_WORDS = Number(process.env.TT_W_WORDS ?? 0.15); // his topic words found in the thread
const W_CARD = Number(process.env.TT_W_CARD ?? 0.5);    // the thread's own words as one vector
const DAY_MS = 18 * 3600_000;    // "today's" threads, searched first
const HISTORY_EXCHANGES = 20;    // the phone sends its last 40 lines: a thread this short is all in them
const KEEP_RAM = 60;             // threads per org kept in memory
const BENCH_MAX = 400;           // bench talks kept in memory at once

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };
const firstSentence = (s) => clip(String(s || '').trim().split(/(?<=[.!?])\s+/)[0], 160);

// ── Lines that reach back ──────────────────────────────────────────────────
// By meaning (board 1292, Dec 7; takes in 1138): the line is compared with labelled lines in three
// languages (reach-labels.json, 'back' and 'other'), never with a word pattern. The patterns it
// replaces read a complaint about the last answer ("why would you pick that") as going back to an
// earlier topic. "strong" lines are almost always about this talk; "weak" ones only count when a
// thread really matches (router.js). A line that cannot be read in time reaches back to nothing.
// Held-out bench (evals/reach/reach_bench.mjs, the hub's embedder, K 5, Dec 7): 14 back lines in three
// languages at 0.009 to 0.195 (back minus other), 15 of 16 other lines at 0.000 or less; a world
// question naming who chose something at 0.069, so it is "weak" and needs a close thread.

const REACH = labelSet('reach-label', [join(dirname(fileURLToPath(import.meta.url)), 'reach-labels.json')], { back: 'back', other: 'other' });
export const REACH_STRONG = 0.07;
export const REACH_WEAK = 0.005;
const REACH_K = 5;
const REACH_WAIT_MS = 900;
setTimeout(() => { REACH.prepare(); }, 9_000).unref?.();

/** Pure: 'strong' | 'weak' | null from back minus other. */
export function reachFromMargin(m) {
  if (m == null || !Number.isFinite(m)) return null;
  return m >= REACH_STRONG ? 'strong' : m >= REACH_WEAK ? 'weak' : null;
}

const _within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms).unref?.())]);

/** back minus other for the line, or null when it cannot be read in time. Never throws. */
export async function reachMargin(text, { waitMs = REACH_WAIT_MS } = {}) {
  try {
    const t = String(text || '').trim();
    if (!t || t.length > 400) return null;
    const t0 = Date.now();
    const vp = lineVector(t, 2000);
    let refs = REACH.refs();
    if (!refs) { await _within(REACH.prepare(), waitMs); refs = REACH.refs(); }
    if (!refs) return null;
    const v = await _within(vp, Math.max(50, waitMs - (Date.now() - t0)));
    if (!v) return null;
    const classes = classScores(v, refs, { cos: cosineSimilarity, k: REACH_K });
    const back = classes.find((x) => x.cls === 'back')?.s;
    const other = classes.find((x) => x.cls === 'other')?.s;
    return back == null || other == null ? null : back - other;
  } catch { return null; }
}

/** 'strong' | 'weak' | null: does his line reach back to something said earlier? Never throws. */
export async function reachesBack(text, opts = {}) {
  return reachFromMargin(await reachMargin(text, opts));
}

// ── Stores ─────────────────────────────────────────────────────────────────
// A store: { threads: [...newest last], current, queue: Promise }. A thread in memory carries its
// lines (bench) or loads them from the events by id (his), plus the exchange vectors seen this run.
const orgStores = new Map();
const benchStores = new Map();

let schemaReady = false;
function ensureSchema() {
  if (schemaReady) return;
  run(`CREATE TABLE IF NOT EXISTS talk_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id TEXT NOT NULL DEFAULT 'org_personal',
    device TEXT,
    name TEXT NOT NULL DEFAULT '',
    claims TEXT NOT NULL DEFAULT '[]',
    open_items TEXT NOT NULL DEFAULT '[]',
    event_ids TEXT NOT NULL DEFAULT '[]',
    vector BLOB,
    n INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
  )`);
  run('CREATE INDEX IF NOT EXISTS idx_talk_threads_org_last ON talk_threads (org_id, last_at)');
  // Nov 29: the model's name for a thread (named_n: how many exchanges it had when named, 0 = the
  // word label still) and the turns in it, so their topic marks can carry the name.
  for (const col of ["named_n INTEGER NOT NULL DEFAULT 0", "turn_ids TEXT NOT NULL DEFAULT '[]'"]) {
    try { run(`ALTER TABLE talk_threads ADD COLUMN ${col}`); } catch { /* already there */ }
  }
  schemaReady = true;
}

function newThread(ex, bench) {
  return { id: null, bench, name: '', namedN: 0, turnIds: [], claims: [], open: [], eventIds: [], lines: [], vecSum: null, n: 0,
    exVecs: [], started_at: ex.at, last_at: ex.at, device: ex.device || null };
}

function orgStore(orgId) {
  let st = orgStores.get(orgId);
  if (st) return st;
  st = { threads: [], current: null, queue: Promise.resolve(), loaded: false };
  orgStores.set(orgId, st);
  return st;
}
function benchStore(device) {
  let st = benchStores.get(device);
  if (st) return st;
  if (benchStores.size >= BENCH_MAX) benchStores.delete(benchStores.keys().next().value);
  st = { threads: [], current: null, queue: Promise.resolve(), loaded: true, bench: true };
  benchStores.set(device, st);
  return st;
}

// His threads from the last day, read once per run so a Craft swap does not start them over.
function loadToday(orgId, st) {
  if (st.loaded) return;
  st.loaded = true;
  try {
    ensureSchema();
    const rows = all(`SELECT * FROM talk_threads WHERE org_id = :org AND last_at >= :since ORDER BY last_at ASC LIMIT ${KEEP_RAM}`,
      { ':org': orgId, ':since': Date.now() - DAY_MS });
    for (const r of rows) st.threads.push(fromRow(r));
    st.current = st.threads[st.threads.length - 1] || null;
  } catch (e) { console.warn('[threads] load:', e.message); }
}

function fromRow(r) {
  const parse = (s) => { try { return JSON.parse(s); } catch { return []; } };
  const vec = r.vector ? fromBlob(r.vector) : null;
  return { id: r.id, bench: false, name: String(r.name || '').replace(/^([a-z])(?=[A-Z])/, (c) => c.toUpperCase()), namedN: r.named_n || 0, turnIds: parse(r.turn_ids || '[]'), claims: parse(r.claims), open: parse(r.open_items), eventIds: parse(r.event_ids),
    lines: null, vecSum: null, cardVec: vec, cardDirty: false, n: r.n || 0, exVecs: [], started_at: r.started_at, last_at: r.last_at, device: r.device };
}

function saveThread(orgId, th) {
  if (th.bench) return;
  try {
    ensureSchema();
    const v = { ':org': orgId, ':device': th.device, ':name': th.name, ':claims': JSON.stringify(th.claims), ':open': JSON.stringify(th.open),
      ':ids': JSON.stringify(th.eventIds.slice(-400)), ':vec': th.cardVec ? toBlob(th.cardVec) : th.vecSum ? toBlob(mean(th)) : null, ':n': th.n, ':l': th.last_at,
      ':nn': th.namedN || 0, ':turns': JSON.stringify((th.turnIds || []).slice(-200)) };
    if (th.id) run(`UPDATE talk_threads SET name = :name, claims = :claims, open_items = :open, event_ids = :ids, vector = :vec, n = :n, last_at = :l, device = :device, named_n = :nn, turn_ids = :turns WHERE id = :id AND org_id = :org`, { ...v, ':id': th.id });
    else th.id = insert(`INSERT INTO talk_threads (org_id, device, name, claims, open_items, event_ids, vector, n, started_at, last_at, named_n, turn_ids) VALUES (:org, :device, :name, :claims, :open, :ids, :vec, :n, :s, :l, :nn, :turns)`, { ...v, ':s': th.started_at }) || null;
  } catch (e) { console.warn('[threads] save:', e.message); }
}

const mean = (th) => th.vecSum.map((x) => x / Math.max(1, th.n));

/** The thread in words, for its one vector: its name, his lines, and what ΠAN said there. */
function cardText(th) {
  return clip([th.name, ...(th.hisLines || []).slice(0, 8), ...th.claims.slice(0, 6)].join(' | '), 1800);
}
// Threads whose words changed get their vector again, a few in one call.
async function freshCards(list, timeoutMs) {
  const dirty = list.filter((t) => t.cardDirty || !t.cardVec);
  for (let i = 0; i < dirty.length; i += 64) {
    const part = dirty.slice(i, i + 64);
    const vecs = await embedBatch(part.map(cardText), timeoutMs);
    if (!vecs) return;
    part.forEach((t, k) => { t.cardVec = vecs[k]; t.cardDirty = false; });
  }
}

// ── Adding an exchange ─────────────────────────────────────────────────────
function recentStems(th) {
  const lines = th.lines ? th.lines.slice(-RECENT_LINES).map((l) => l.text) : [...(th.hisLines || []).slice(-3), ...th.claims.slice(-3)];
  return contentStems(lines.join(' '));
}

/** Does this exchange belong to the thread that is going on? Rules first, then the vector. */
function staysIn(th, ex, vec) {
  if (!th || ex.at - th.last_at > GAP_MS) return false;
  const his = contentStems(ex.his);
  if (his.size < 2) return true;                                 // "why?", "okay", "which one"
  const recent = recentStems(th);
  if ([...his].some((s) => recent.has(s))) return true;          // a word of the topic comes back
  // Against the thread's last few exchanges, not its whole mean: a long thread's mean turns generic
  // and swallowed every topic after it (offline, threshold 0.45: one thread for a 137 line talk).
  const lastFew = th.exVecs.slice(-LOCAL_EX);
  const whole = lastFew.length ? lastFew[0].map((_, i) => lastFew.reduce((a, v) => a + v[i], 0) / lastFew.length) : th.vecSum ? mean(th) : th.cardVec;
  if (vec && whole) return cosineSimilarity(vec, whole) >= SAME_COS;
  return false;
}

function addTo(th, ex, vec) {
  if (th.lines) th.lines.push({ who: 'User', text: ex.his, at: ex.at }, { who: 'PAN', text: ex.said, at: ex.at });
  if (ex.eventId) th.eventIds.push(ex.eventId);
  if (ex.turnId) th.turnIds = [...(th.turnIds || []), ex.turnId].slice(-200);
  th.hisLines = [...(th.hisLines || []), ex.his].slice(-12);
  const said = firstSentence(ex.said);
  if (said && !th.claims.includes(said)) th.claims = [...th.claims, said].slice(-8);
  th.open = /\?\s*$/.test(String(ex.said || '').trim()) ? [clip(ex.said.trim().split(/(?<=[.!?])\s+/).pop(), 140)] : [];
  if (vec) {
    th.vecSum = th.vecSum ? th.vecSum.map((x, i) => x + vec[i]) : vec.slice();
    th.n += 1;
    th.exVecs.push(vec);
    if (th.exVecs.length > 60) th.exVecs.shift();
  }
  // Until the model names it (nameSoon), a word label from his first lines.
  if (!th.namedN && ((th.hisLines.length <= 6) || !th.name)) th.name = topicLabel(th.hisLines.slice(0, 6)) || topicLabel([said]) || th.name || 'this';
  th.last_at = ex.at;
  th.cardDirty = true;
}

function place(st, ex, vec, orgId) {
  let th = st.current;
  if (!staysIn(th, ex, vec)) {
    th = newThread(ex, !!st.bench);
    if (st.bench) th.lines = [];
    st.threads.push(th);
    if (st.threads.length > KEEP_RAM && !st.bench) st.threads.shift();
    st.current = th;
  } else if (th && !th.lines && st.bench) th.lines = [];
  addTo(th, ex, vec);
  saveThread(orgId, th);
}

/**
 * One answered turn: his line and ΠAN's reply. Returns at once; the vector and the thread work run
 * in the background, one turn after another per org (or per bench device).
 */
export function noteThreadTurn({ orgId = 'org_personal', device = null, his, said, eventId = null, turnId = null, at = Date.now(), bench = false }) {
  const h = String(his || '').trim(), s = String(said || '').trim();
  if (!h || !s || s.startsWith('[')) return;
  const st = bench ? benchStore(device) : orgStore(orgId);
  const ex = { his: h, said: s, at, eventId, turnId, device };
  st.queue = st.queue.then(async () => {
    if (!bench) loadToday(orgId, st);
    const vecs = await embedBatch([`${h}\n${s}`], 15000);
    place(st, ex, vecs?.[0] || null, orgId);
    // The thread's own vector, again now its words changed: ready before he ever reaches back.
    if (st.current && W_CARD > 0) { await freshCards([st.current], 15000); saveThread(orgId, st.current); }
    if (st.current) nameSoon(st.current, orgId);
  }).catch((e) => console.warn('[threads] note:', e.message));
}

/**
 * A bench talk fed in at once (POST /api/v1/threads/bench-ingest): the lines so far, User/PAN in
 * turn, placed exactly as live turns would be, the vectors read in a few calls. Waits until done.
 */
export async function ingestBench(device, lines, at0 = Date.now() - 3600_000) {
  if (!/-bench$/.test(String(device || ''))) throw new Error('bench devices only');
  const st = benchStore(device);
  const exs = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const [w1, t1] = lines[i], [w2, t2] = lines[i + 1];
    if (w1 === 'User' && w2 === 'PAN') { exs.push({ his: t1, said: t2, at: at0 + exs.length * 20_000, device }); i++; }
  }
  // Only what this store has not seen yet (a talk is fed again before each of its jump-backs).
  const seen = st.seenExchanges || 0;
  const fresh = exs.slice(seen);
  const vecs = [];
  for (let i = 0; i < fresh.length; i += 64) {
    const part = await embedBatch(fresh.slice(i, i + 64).map((e) => `${e.his}\n${e.said}`), 60000);
    vecs.push(...(part || fresh.slice(i, i + 64).map(() => null)));
  }
  await st.queue;
  fresh.forEach((ex, k) => place(st, ex, vecs[k], 'bench'));
  st.seenExchanges = exs.length;
  // Named as live threads are, before the bench asks anything (a name is part of what is searched).
  // A thread that passed 2 and 5 exchanges inside one feed is named once, at its size now.
  const t0 = Date.now();
  const jobs = st.threads.map((th) => nameSoon(th, 'bench')).filter(Boolean);
  await Promise.all(jobs);
  return { exchanges: exs.length, added: fresh.length, threads: st.threads.length, named: jobs.length, name_ms: Date.now() - t0 };
}

// ── Naming a thread ────────────────────────────────────────────────────────
// The owner, Nov 29: the topic line on his phone read "yeah had pick" and "dates need somebody",
// word bags from his lines. The hub model names a thread instead, the way a person would call the
// topic, once it has 2 exchanges and again at 5. In the background only: after he has been quiet
// 8 s and no turn is running, one call at a time, a few tokens. Bench threads are named the same way.
const NAME_AT = [2, 5];
const QUIET_NAME_MS = 8000;
let nameQueue = Promise.resolve();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** The hub model that names threads: voice_world_model (a bench device's own one first). */
function namingModel(bench) {
  const read = (k) => String(get(`SELECT value FROM settings WHERE key = '${k}'`)?.value || '').replace(/^"|"$/g, '').trim();
  try {
    const b = bench ? read('voice_world_model_bench') : '';
    const w = read('voice_world_model');
    // "bench=<model>": benchmark devices only, as the router reads it (worldModel)
    const v = /^(?:ollama|reader):\S+$/.test(b) ? b : w.startsWith('bench=') && !bench ? '' : w.replace(/^bench=/, '');
    return /^(?:ollama|reader):\S+$/.test(v) ? v : '';
  } catch { return ''; }
}

async function waitQuiet() {
  while (Date.now() - (globalThis.__panLastVoiceAt || 0) < QUIET_NAME_MS || (globalThis.__panTurnsRunning || 0) > 0) await delay(1000);
}

/** The model's words, cut to a short topic name, or '' when they are not one. */
export function cleanName(raw) {
  let t = String(raw || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  t = t.replace(/^(?:topic|name|title)\s*:\s*/i, '').replace(/^["'“”‘’*\s]+|["'“”‘’*.!\s]+$/g, '').trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 7 || t.length > 60 || /[{}[\]<>]|AMBIENT/i.test(t)) return '';
  // "Dinner for tonight" -> "dinner for tonight", but GPS and AI stay as they are
  return (/^[A-Z](?![A-Z])/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t).replace(/\s+/g, ' ');
}

function namePrompt(lines) {
  const talk = lines.slice(0, 10).map((l) => `${l.who}: ${clip(l.text, 200)}`).join('\n');
  return `Here is part of a conversation between a person (User) and PAN, his voice assistant.\n\n${talk}\n\n`
    + 'What would a person call the topic of this part? Answer with a short noun phrase of 2 to 5 words, '
    + 'in the language of the conversation, like "a gift for his sister", "fixing the bike brakes" or '
    + '"the trip to the lake". Only the phrase, nothing else.';
}

async function nameNow(th, orgId) {
  const lines = threadLines(th);
  if (lines.length < 4) return;
  const model = namingModel(th.bench);
  if (!model) return;
  const n = th.n;
  await waitQuiet();
  const t0 = Date.now();
  let raw = '';
  try {
    const { askAIWithFallback } = await import('./llm-fallback.js');
    raw = await askAIWithFallback(namePrompt(lines), { chain: [model], maxTokens: 16, temperature: 0, timeout: 30_000,
      caller: 'thread-name', callerClass: 'background', _skipAnonymize: true });
  } catch (e) { console.warn('[threads] name:', e.message); return; }
  const name = cleanName(raw);
  th.nameMs = Date.now() - t0;
  if (!name) return;
  th.bag = th.bag || th.name;
  th.name = name;
  th.namedN = Math.min(n, NAME_AT[NAME_AT.length - 1]);
  th.cardDirty = true;
  if (th.bench) return;
  saveThread(orgId, th);
  // The topic marks of its turns carry the name now: the phone keeps the newest mark per turn.
  for (const turn of th.turnIds || []) {
    try { recordTiming({ turn, device: th.device, stage: 'topic', topic: `th${th.id}`, label: name }); } catch {}
  }
  console.log(`[threads] named "${name}" at ${n} exchanges (${th.nameMs} ms)`);
}

/** Queues a name for the thread when it has just reached 2 or 5 exchanges. Returns the job. */
function nameSoon(th, orgId) {
  if (th.naming) return th.naming;
  const due = NAME_AT.filter((k) => th.n >= k && (th.namedN || 0) < k);
  if (!due.length) return null;
  const job = nameQueue.then(() => nameNow(th, orgId)).catch(() => {}).finally(() => { th.naming = null; });
  th.naming = job;
  nameQueue = job;
  return job;
}

/** The current thread's model name for the conversation state line, or null. */
export function currentThreadName(orgId = 'org_personal', maxAgeMs = 15 * 60_000) {
  const th = orgStores.get(orgId)?.current;
  return th && th.namedN && Date.now() - th.last_at <= maxAgeMs ? th.name : null;
}

/**
 * His voice turns from before threads existed, threaded now (POST /api/v1/talk-threads/rebuild,
 * owner): the kept RouterCommand events of the last `hours`, oldest first, through noteThreadTurn
 * as if they had just happened, named the same way. Turns already in a thread are skipped.
 */
export function rebuildFromEvents(orgId = 'org_personal', hours = 72) {
  const st = orgStore(orgId);
  loadToday(orgId, st);
  const have = new Set(st.threads.flatMap((t) => t.eventIds || []));
  const since = new Date(Date.now() - hours * 3600_000);
  const stamp = new Date(since.getTime() - since.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = all(`SELECT id, data, created_at FROM events WHERE event_type = 'RouterCommand' AND org_id = :org AND created_at >= :since ORDER BY id ASC LIMIT 2000`,
    { ':org': orgId, ':since': stamp });
  let added = 0;
  for (const r of rows) {
    if (have.has(r.id)) continue;
    let d = {}; try { d = JSON.parse(r.data); } catch { continue; }
    if (d.source !== 'phone-voice' || !d.text || !d.result) continue;
    const at = new Date(String(r.created_at).replace(' ', 'T')).getTime() || Date.now();
    noteThreadTurn({ orgId, device: d.device_id || null, his: d.text, said: d.result, eventId: r.id, turnId: d.turn_id || null, at });
    added++;
  }
  return { events: rows.length, added };
}

/** For the phone's topic marks (GET /api/v1/voice/topics): turn id -> { topic, label } of his named threads. */
export function namesForTurns(turns, orgId = 'org_personal') {
  const st = orgStore(orgId);
  loadToday(orgId, st);
  const want = new Set((turns || []).filter(Boolean));
  const out = {};
  for (const th of st.threads) {
    if (!th.namedN || !th.id) continue;
    for (const t of th.turnIds || []) if (want.has(t)) out[t] = { topic: `th${th.id}`, label: th.name };
  }
  return out;
}

/** A bench device's threads with their names, for the bench's name check. */
export function benchThreadNames(device) {
  return (benchStores.get(device)?.threads || []).map((t) => ({ name: t.name, bag: t.bag || (t.namedN ? '' : t.name), named: !!t.namedN,
    n: t.n, pan: (t.lines || []).filter((l) => l.who === 'PAN').map((l) => l.text), ms: t.nameMs || null }));
}

// ── Finding a thread ───────────────────────────────────────────────────────
function score(th, q, qStems) {
  if (!th.vecSum && !th.cardVec) return 0;
  const c = th.vecSum ? cosineSimilarity(q, mean(th)) : 0;
  const card = th.cardVec ? cosineSimilarity(q, th.cardVec) : c;
  const best = th.exVecs.length ? Math.max(...th.exVecs.map((v) => cosineSimilarity(q, v))) : c;
  const words = contentStems([th.name, ...(th.hisLines || []), ...th.claims].join(' '));
  const shared = qStems.size ? [...qStems].filter((s) => words.has(s)).length / qStems.size : 0;
  return W_CARD * card + (1 - W_CARD) * (W_MEAN * c + (1 - W_MEAN) * best) + W_WORDS * shared;
}

// "back to", "what did you pick for": the reaching words say nothing about which topic.
const REACH_WORDS = /\b(?:back to|what (?:did|was it|were|was that|was the)|you (?:just |earlier )?(?:said|picked|chose|named|suggested|wanted|came up with|went with|told me)|my ai|again|earlier|remind me|who (?:came up with|suggested|picked|named)|thing|stuff|one)\b/gi;

/**
 * The thread his line goes back to, or null. Today's threads first, then older ones of his. Bench
 * devices search only their own talk. { thread, score, lines } with the lines read for the prompt.
 */
export async function findThread({ orgId = 'org_personal', device = null, text, bench = false, timeoutMs = 1500 }) {
  const st = bench ? benchStores.get(device) : orgStore(orgId);
  if (!st) return null;
  if (!bench) loadToday(orgId, st);
  const topicWords = String(text || '').replace(REACH_WORDS, ' ').replace(/\s+/g, ' ').trim() || String(text || '');
  // Where the time goes (board 1184: his thread lookups took about 1.2 s on Dec 1), logged when slow.
  const t0 = Date.now();
  const took = {};
  const vecs = await embedBatch([topicWords], timeoutMs);
  took.embed = Date.now() - t0;
  const q = vecs?.[0];
  if (!q) return null;
  const qStems = contentStems(topicWords);
  let pool = st.threads.filter((t) => bench || Date.now() - t.last_at <= DAY_MS);
  if (W_CARD > 0) { const c0 = Date.now(); await freshCards(pool, Math.max(timeoutMs, 4000)); took.cards = Date.now() - c0; }
  let best = null;
  const pick = (list) => { for (const th of list) { const s = score(th, q, qStems); if (!best || s > best.score) best = { thread: th, score: s }; } };
  pick(pool);
  if (!bench && (!best || best.score < FIND_MIN)) {
    const o0 = Date.now();
    try {
      ensureSchema();
      const older = all(`SELECT * FROM talk_threads WHERE org_id = :org AND last_at < :since ORDER BY last_at DESC LIMIT 500`,
        { ':org': orgId, ':since': Date.now() - DAY_MS }).map(fromRow);
      pick(older);
    } catch (e) { console.warn('[threads] older:', e.message); }
    took.older = Date.now() - o0;
  }
  const all_ms = Date.now() - t0;
  if (all_ms > 300) console.log(`[threads] find took ${all_ms} ms (${Object.entries(took).map(([k, v]) => `${k} ${v}`).join(', ')}; ${pool.length} today)`);
  if (!best || best.score < FIND_MIN) return best ? { thread: null, score: best.score } : null;
  // The topic he is on right now (ΠAN report 117, Dec 7): its lines are the last lines the phone sends
  // already, so going "back" to it only makes the model repeat its own last reply.
  const current = best.thread === st.current && best.thread.n <= HISTORY_EXCHANGES;
  return { ...best, current, lines: pickLines(st, best.thread, q) };
}

// What to show from a found thread. A topic is sometimes cut in two where the talk drifted, so the
// threads either side come along when they are short, and the exchanges closest to his line are
// the ones shown (with the thread's first one), in the order they were said.
function pickLines(st, th, q) {
  const i = st.threads.indexOf(th);
  const near = [th];
  if (th.lines && i >= 0) {
    for (const j of [i - 1, i + 1]) { const o = st.threads[j]; if (o && o.lines && o.n <= 4) near.push(o); }
  }
  near.sort((a, b) => a.started_at - b.started_at);
  const exs = [];
  for (const t of near) {
    const lines = threadLines(t);
    for (let k = 0; k + 1 < lines.length; k += 2) exs.push({ his: lines[k], said: lines[k + 1], vec: t.exVecs[k / 2] || null, first: k === 0 && t === th });
  }
  if (exs.length <= 6 || !exs.some((e) => e.vec)) return exs.slice(0, 3).concat(exs.length > 6 ? exs.slice(-3) : []).flatMap((e) => [e.his, e.said]);
  const ranked = exs.map((e, k) => ({ k, s: e.vec ? cosineSimilarity(q, e.vec) : -1 })).sort((a, b) => b.s - a.s).slice(0, 4).map((r) => r.k);
  const keep = new Set([...ranked, exs.findIndex((e) => e.first)]);
  const out = [];
  let last = -2;
  for (let k = 0; k < exs.length; k++) {
    if (!keep.has(k)) continue;
    if (last >= 0 && k > last + 1) out.push(null);
    out.push(exs[k].his, exs[k].said);
    last = k;
  }
  return out;
}

// The thread's lines: in memory for a bench talk, read back from the events for his.
function threadLines(th) {
  if (th.lines) return th.lines;
  if (!th.eventIds?.length) return [];
  try {
    const ids = th.eventIds.slice(-60).map(Number).filter(Number.isFinite).join(',');
    const rows = all(`SELECT data, created_at FROM events WHERE id IN (${ids}) ORDER BY id ASC`);
    const out = [];
    for (const r of rows) {
      let d = {}; try { d = JSON.parse(r.data); } catch {}
      if (d.text) out.push({ who: 'User', text: String(d.text) });
      if (d.result) out.push({ who: 'PAN', text: String(d.result) });
    }
    return out;
  } catch { return []; }
}

/**
 * The thread for the prompt: its name, its first and last lines (the pick is usually early, where
 * it ended is late), and what ΠAN itself said there. About 300 words at most: the hub model reads
 * about 165 a second.
 */
export function threadBlock(hit) {
  if (!hit?.thread) return '';
  const th = hit.thread;
  const shown = (hit.lines || []).slice(0, 14);
  const body = shown.map((l) => l ? `${l.who}: ${clip(l.text, 180)}` : '...').join('\n');
  const said = th.claims.slice(0, 6).map((c) => `"${c}"`).join(' ');
  return [`Earlier in this talk, about ${th.name || 'this'} (the PAN lines are yours, you said them):`, body,
    said ? `What you said there yourself: ${said}` : ''].filter(Boolean).join('\n');
}

/** Today's threads, for GET /api/v1/threads (owner) and the tests. Never the lines themselves. */
export function threadsNow(orgId = 'org_personal') {
  const st = orgStore(orgId);
  loadToday(orgId, st);
  return st.threads.map((t) => ({ id: t.id, name: t.name, word_label: t.bag || (t.namedN ? '' : t.name), named: !!t.namedN, claims: t.claims, open: t.open, exchanges: t.n, turn_ids: t.turnIds || [], started_at: t.started_at, last_at: t.last_at }));
}

/** For tests: forget a bench device's talk. */
export function dropBench(device) { benchStores.delete(device); }

/** For the offline check: a bench device's threads in order. */
export function benchThreads(device) { return benchStores.get(device)?.threads || []; }

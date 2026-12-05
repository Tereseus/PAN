// The data dividend, the hub's side (tasks 1093 and 1095, the owner Nov 27; built Nov 28).
//
// Off until the person turns it on in Settings > Privacy; installing it shares nothing. With it on:
//   1. A buyer's question comes in (POST /api/v1/dividend/questions, routes/dividend.js): who asks,
//      what, what it pays per answer, when the offer ends, and the topic words that bound what of
//      his memory it may read. Only a buyer with a signed key from setting `dividend_buyer_keys`, or
//      the owner (a made-up test question from Developer options, always marked test), can add one.
//   2. First yes, "may it run?": he sees the question and exactly which of his lines it would read.
//      On yes it runs HERE, on the hub's own Ollama (127.0.0.1:11434) with a local model only
//      (setting dividend_model, else the hub model voice_world_model). No cloud model, no other
//      machine. The draft answer is kept with the ids of the lines it read.
//   3. Second yes, "may it leave?": he sees the draft and the exact JSON that would leave, and can
//      edit it or say no. On yes the answer is scrubbed (anonymize.js, anonymizer.js, his own names
//      and places from memory_things, the owner's name, long numbers). If the scrub changed anything
//      it goes back to him to read again; nothing is marked ready on text he has not seen.
//   4. Ready: if setting `dividend_buyer_endpoint` is set the answer JSON ({question_ref, answer},
//      nothing else) is posted there; empty (the default) it stays "ready_to_send" and nothing leaves.
//      A test question never leaves, whatever the endpoint.
//   5. Each sent answer adds a ledger row: the amount, 99% his and 1% to the project, status
//      "owed_not_paid". NUMBERS ONLY: nothing here pays, moves or holds money.
//
// Not built: the real buyer side (a market, buyer sign up, a buyer reaching the hub past apiAuth in
// server.js, which in token mode wants a login), payments of any kind, the Foundation's wallet.

import crypto from 'crypto';
import { all, get, run, insert } from './db.js';
import { eventSigned } from './device-proof.js';
import { anonymize as anonymizeText } from './anonymize.js';
import { anonymize as nameScrub } from './anonymizer.js';

const HUB_OLLAMA = 'http://127.0.0.1:11434';   // the hub's own Ollama, never another machine
const RUN_MS = 180_000;        // a hub CPU model reading 30 lines can take a while
const MAX_LINES = 30;          // lines of his a question may read
const LINE_CHARS = 300;
const ANSWER_CHARS = 800;
const MAX_OPEN = 200;          // open questions kept at once
const SIG_WINDOW_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const OPEN_STEPS = ['waiting_run', 'running', 'waiting_send', 'ready_to_send'];

let schemaReady = false;
function ensureSchema() {
  if (schemaReady) return;
  run(`CREATE TABLE IF NOT EXISTS dividend_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asked_at INTEGER NOT NULL,
    buyer TEXT NOT NULL,
    question TEXT NOT NULL,
    run_summary TEXT NOT NULL DEFAULT '',
    run_json TEXT NOT NULL DEFAULT '{}',
    answer_summary TEXT NOT NULL DEFAULT '',
    answer_json TEXT NOT NULL DEFAULT '',
    step TEXT NOT NULL DEFAULT 'waiting_run',
    run_yes_at INTEGER,
    send_yes_at INTEGER,
    no_at INTEGER
  )`);
  // Added Nov 28 (the run, the review, the send). run_json holds {reads, days, ids}: the lines the
  // first yes lets it read. answer_summary is the draft; answer_json the exact JSON that would leave.
  for (const col of [
    "source TEXT NOT NULL DEFAULT 'buyer'", 'buyer_id TEXT', 'buyer_ref TEXT',
    'pay_micros INTEGER NOT NULL DEFAULT 0', "currency TEXT NOT NULL DEFAULT 'USD'", 'expires_at INTEGER',
    "used_ids TEXT NOT NULL DEFAULT '[]'", 'model TEXT', 'run_error TEXT',
    'scrubbed INTEGER NOT NULL DEFAULT 0', 'edited INTEGER NOT NULL DEFAULT 0',
    'ready_at INTEGER', 'sent_at INTEGER', 'send_error TEXT', 'test INTEGER NOT NULL DEFAULT 0',
  ]) { try { run(`ALTER TABLE dividend_questions ADD COLUMN ${col}`); } catch {} }
  run(`CREATE TABLE IF NOT EXISTS dividend_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL UNIQUE,
    at INTEGER NOT NULL,
    buyer TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount_micros INTEGER NOT NULL,
    his_micros INTEGER NOT NULL,
    project_micros INTEGER NOT NULL,
    status TEXT NOT NULL,
    paid INTEGER NOT NULL DEFAULT 0,
    test INTEGER NOT NULL DEFAULT 0
  )`);
  schemaReady = true;
}

function setting(key) {
  try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value ?? '').replace(/^"|"$/g, '').trim(); }
  catch { return ''; }
}
function putSetting(key, value) {
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (:k, :v, datetime('now','localtime'))", { ':k': key, ':v': value });
}

/** The Privacy switch. Off unless the person turned it on. */
export function dividendOn() {
  const v = setting('data_dividend_on');
  return v === 'true' || v === '1';
}

export function setDividendOn(on) {
  putSetting('data_dividend_on', on ? 'true' : 'false');
  return dividendOn();
}

/** Where a ready answer is posted. Empty (the default): nothing leaves, it stays ready to send. */
export function buyerEndpoint() {
  const v = setting('dividend_buyer_endpoint');
  return /^https?:\/\/\S+$/i.test(v) ? v : '';
}
export function setBuyerEndpoint(url) {
  const v = String(url ?? '').trim();
  if (v && !/^https?:\/\/[^\s/]+\S*$/i.test(v)) return { ok: false, error: 'buyer_endpoint must be an http(s) address or empty' };
  putSetting('dividend_buyer_endpoint', v);
  return { ok: true, endpoint_set: !!buyerEndpoint() };
}

// ── Money as numbers only ────────────────────────────────────────────────────────────────────────

/** 99 of every 100 to the person, 1 to the project, out of what the buyer pays. Millionths. */
export function split(amountMicros) {
  const amount = Math.max(0, Math.round(Number(amountMicros) || 0));
  const project = Math.round(amount / 100);
  return { amount, his: amount - project, project };
}
const toMicros = (n) => Math.round(Number(n) * 1e6);
const fromMicros = (m) => Math.round(Number(m || 0)) / 1e6;

// ── The buyer's key ──────────────────────────────────────────────────────────────────────────────

/** Setting dividend_buyer_keys: {"<buyer id>": {"name": "...", "key": "<32+ chars>"}} or {"<id>": "<key>"}. */
function buyerKeys() {
  try { const o = JSON.parse(setting('dividend_buyer_keys') || '{}'); return o && typeof o === 'object' ? o : {}; }
  catch { return {}; }
}
function canonical(b = {}) {
  return JSON.stringify({ buyer: b.buyer ?? '', question: b.question ?? '', pay: b.pay ?? null, currency: b.currency ?? 'USD',
    expires_at: b.expires_at ?? null, reads: b.reads ?? [], days: b.days ?? null, ref: b.ref ?? '' });
}
/** The signature a buyer sends in x-pan-buyer-sig: hex HMAC-SHA256 of "<ts>.<canonical body>". */
export function signBuyer(key, ts, body) {
  return crypto.createHmac('sha256', String(key)).update(`${ts}.${canonical(body)}`).digest('hex');
}
const seenSigs = new Map();   // sig -> ts, so one signed request is taken once
/**
 * null when the request carries no buyer header (then only the owner may add). Otherwise
 * {ok:true, buyer_id, name} or {ok:false, error}. The buyer's name is the key's, never the body's.
 */
export function verifyBuyer(headers = {}, body = {}, now = Date.now()) {
  const id = String(headers['x-pan-buyer'] || '').trim();
  if (!id) return null;
  const entry = buyerKeys()[id];
  const key = typeof entry === 'string' ? entry : entry?.key;
  if (!key || String(key).length < 32) return { ok: false, error: 'unknown buyer' };
  const ts = Number(headers['x-pan-buyer-ts']);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIG_WINDOW_MS) return { ok: false, error: 'stale signature' };
  const sig = String(headers['x-pan-buyer-sig'] || '');
  const want = signBuyer(key, ts, body);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return { ok: false, error: 'bad signature' };
  for (const [s, t] of seenSigs) if (now - t > SIG_WINDOW_MS * 2) seenSigs.delete(s);
  if (seenSigs.has(sig)) return { ok: false, error: 'replayed' };
  seenSigs.set(sig, now);
  const name = (typeof entry === 'object' && entry?.name) ? String(entry.name).slice(0, 80) : id;
  return { ok: true, buyer_id: id, name };
}

// ── What of his memory a question reads ──────────────────────────────────────────────────────────

const WORD = /^[\p{L}\p{N}][\p{L}\p{N} '-]{1,29}$/u;
function cleanReads(reads) {
  if (!Array.isArray(reads)) return null;
  const out = [...new Set(reads.map((w) => String(w ?? '').trim().toLowerCase()).filter((w) => WORD.test(w)))];
  return out.length >= 1 && out.length <= 8 && out.length === reads.length ? out : null;
}

/** His spoken line of one RouterCommand event, or null (test turns are not his). */
function hisLine(e) {
  let d = {};
  try { d = JSON.parse(e.data); } catch { return null; }
  const dev = String(d.device_id || d.context?.device_id || '');
  if (d.context?.source === 'benchmark' || d.source === 'benchmark' || /-bench$/.test(dev)) return null;
  const text = String(d.text || '').replace(/\s+/g, ' ').trim();
  return text ? { id: e.id, when: String(e.created_at).slice(0, 16), text: text.slice(0, LINE_CHARS) } : null;
}

/**
 * The ids of his own spoken lines (RouterCommand, owner's memory, not sensitive) that hold one of
 * the topic words, in the last `days` days, newest first, at most MAX_LINES. Read through events_fts.
 */
export function linesFor(reads, days, { signedOnly = false, signed = eventSigned } = {}) {
  const words = cleanReads(reads);
  if (!words) return [];
  const match = words.map((w) => `"${w.replace(/"/g, '')}"`).join(' OR ');
  let rows = [];
  try {
    rows = all(`SELECT e.id, e.data, e.created_at
                FROM (SELECT rowid AS fid FROM events_fts WHERE events_fts MATCH :m ORDER BY rowid DESC LIMIT 400) f
                CROSS JOIN events e ON e.id = f.fid
                WHERE e.event_type = 'RouterCommand' AND e.org_id = 'org_personal' AND COALESCE(e.sensitivity, 0) < 2
                  AND e.created_at >= datetime('now', 'localtime', :since)
                ORDER BY e.id DESC LIMIT 120`, { ':m': match, ':since': `-${Math.round(days)} days` });
  } catch { return []; }
  const ids = [];
  // A real buyer's question reads only lines his phone signed (device-proof.js, board 1245): a made
  // up or edited line, or one from a device that cannot sign, counts zero. His own test questions
  // read every line and say how many were signed.
  for (const r of rows) {
    if (!hisLine(r)) continue;
    if (signedOnly) { let ok = false; try { ok = signed(r); } catch {} if (!ok) continue; }
    ids.push(Number(r.id));
    if (ids.length >= MAX_LINES) break;
  }
  return ids;
}

/** Those lines as he would see them; a line he has since forgotten drops out. */
export function readLines(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger).slice(0, MAX_LINES);
  if (!list.length) return [];
  const rows = all(`SELECT id, data, created_at FROM events WHERE event_type = 'RouterCommand' AND id IN (${list.join(',')})`);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return list.map((id) => byId.get(id)).filter(Boolean).map(hisLine).filter(Boolean);
}

// ── Questions in ─────────────────────────────────────────────────────────────────────────────────

function parseWhen(v) {
  if (v == null || v === '') return NaN;
  const n = typeof v === 'number' ? v : (/^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v)));
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Add one buyer question. `from` is {source:'buyer', buyer_id, name} (a verified key) or
 * {source:'owner_test'} (always marked test). Returns {ok, id, step} or {ok:false, error, code}.
 */
export function addQuestion(body = {}, from = {}, now = Date.now()) {
  ensureSchema();
  if (!dividendOn()) return { ok: false, code: 409, error: 'dividend_off' };
  const test = from.source !== 'buyer';
  const question = String(body.question ?? '').replace(/\s+/g, ' ').trim();
  if (question.length < 10 || question.length > 500) return { ok: false, code: 400, error: 'question must be 10 to 500 characters' };
  const pay = Number(body.pay);
  if (!Number.isFinite(pay) || pay <= 0 || pay > 1000) return { ok: false, code: 400, error: 'pay must be a number above 0 and at most 1000 per answer' };
  const currency = String(body.currency ?? 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, code: 400, error: 'currency must be three letters' };
  let expires = parseWhen(body.expires_at);
  if (!Number.isFinite(expires) && test) expires = now + 7 * DAY_MS;
  if (!Number.isFinite(expires) || expires <= now || expires > now + 366 * DAY_MS) return { ok: false, code: 400, error: 'expires_at must be in the future, within a year' };
  const reads = cleanReads(body.reads);
  if (!reads) return { ok: false, code: 400, error: 'reads must be 1 to 8 topic words (letters, numbers, spaces)' };
  const days = body.days == null ? 90 : Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) return { ok: false, code: 400, error: 'days must be 1 to 365' };
  const ref = String(body.ref ?? '').trim().slice(0, 80);
  const buyer = test
    ? `${String(body.buyer ?? 'A test buyer').replace(/\s+/g, ' ').trim().slice(0, 60) || 'A test buyer'} (test)`
    : String(from.name || from.buyer_id).slice(0, 80);
  if (!test && ref && get('SELECT id FROM dividend_questions WHERE buyer_id = :b AND buyer_ref = :r', { ':b': from.buyer_id, ':r': ref })) {
    return { ok: false, code: 409, error: 'this buyer already asked a question with that ref' };
  }
  const open = get(`SELECT COUNT(*) AS n FROM dividend_questions WHERE step IN (${OPEN_STEPS.map((s) => `'${s}'`).join(',')})`)?.n || 0;
  if (open >= MAX_OPEN) return { ok: false, code: 429, error: 'too many open questions' };

  const ids = linesFor(reads, days, { signedOnly: !test });
  const signedLines = test ? ids.filter((i) => { try { return eventSigned(get('SELECT data FROM events WHERE id = :id', { ':id': i })); } catch { return false; } }).length : ids.length;
  const runSummary = `It reads only what you said about ${reads.join(', ')} in the last ${days} days: ` +
    `${ids.length} ${ids.length === 1 ? 'line' : 'lines'}. Nothing else in your memory. It runs on your hub, with your hub's own model.`;
  const id = insert(`INSERT INTO dividend_questions (asked_at, buyer, question, run_summary, run_json, step, source, buyer_id, buyer_ref,
                       pay_micros, currency, expires_at, test)
                     VALUES (:at, :buyer, :q, :rs, :rj, 'waiting_run', :src, :bid, :ref, :pay, :cur, :exp, :test)`, {
    ':at': now, ':buyer': buyer, ':q': question, ':rs': runSummary, ':rj': JSON.stringify({ reads, days, ids, signed: signedLines }),
    ':src': test ? 'owner_test' : 'buyer', ':bid': test ? null : from.buyer_id, ':ref': ref || null,
    ':pay': toMicros(pay), ':cur': currency, ':exp': expires, ':test': test ? 1 : 0,
  });
  return { ok: true, id: Number(id), step: 'waiting_run', test, lines: ids.length };
}

// ── Listing ──────────────────────────────────────────────────────────────────────────────────────

function tidy(now = Date.now()) {
  // An offer that ended can no longer run or leave.
  run(`UPDATE dividend_questions SET step = 'expired' WHERE expires_at IS NOT NULL AND expires_at < :now
       AND step IN ('waiting_run', 'waiting_send', 'ready_to_send')`, { ':now': now });
  // A run the hub lost (a restart mid-run) goes back to waiting for his yes.
  run(`UPDATE dividend_questions SET step = 'waiting_run', run_error = 'interrupted'
       WHERE step = 'running' AND (run_yes_at IS NULL OR run_yes_at < :old)`, { ':old': now - RUN_MS * 2 });
}

function row(id) {
  ensureSchema();
  return get('SELECT * FROM dividend_questions WHERE id = :id', { ':id': Number(id) || 0 });
}
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

/** One question as the phone shows it: no internals, his lines hydrated (they stay on his devices). */
function view(q) {
  const rj = parse(q.run_json, {});
  const used = parse(q.used_ids, []);
  const ran = Array.isArray(used) && used.length > 0;
  return {
    id: q.id, asked_at: q.asked_at, buyer: q.buyer, question: q.question, step: q.step, test: !!q.test,
    pay: fromMicros(q.pay_micros), currency: q.currency, expires_at: q.expires_at,
    reads: rj.reads || [], days: rj.days || null,
    // How many of the lines it reads were signed by his phone (device-proof.js, board 1245).
    signed_lines: Number.isInteger(rj.signed) ? rj.signed : null,
    run_summary: q.run_summary, run_error: q.run_error || null,
    // What of his data it reads (before the run) or read (after): the exact lines.
    data_used: readLines(ran ? used : rj.ids || []), data_used_is: ran ? 'read' : 'would_read',
    answer: q.answer_summary || '', answer_json: q.answer_json || '',
    model: q.model || null, edited: !!q.edited, scrubbed: q.scrubbed || 0,
    send_error: q.send_error || null, sent_at: q.sent_at || null,
    his_share: fromMicros(split(q.pay_micros).his), project_share: fromMicros(split(q.pay_micros).project),
  };
}

/** Buyer questions, newest first, with the step each is at. */
export function dividendQuestions(limit = 50) {
  ensureSchema();
  tidy();
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  return all('SELECT * FROM dividend_questions ORDER BY asked_at DESC, id DESC LIMIT :n', { ':n': n }).map(view);
}
export function dividendQuestion(id) {
  ensureSchema();
  tidy();
  const q = row(id);
  return q ? view(q) : null;
}

// ── The run (first yes) ──────────────────────────────────────────────────────────────────────────

/** The hub's local model for a run: dividend_model, else the hub model. Only ollama:<name>. */
export function localModel() {
  for (const key of ['dividend_model', 'voice_world_model', 'voice_hub_paths_model']) {
    const v = setting(key).replace(/^bench=/, '');
    if (/^ollama:\S+$/.test(v)) return v;
  }
  return '';
}

async function askHubOllama(model, prompt) {
  const resp = await fetch(`${HUB_OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model.replace(/^ollama:/, ''), messages: [{ role: 'user', content: prompt }],
      stream: false, think: false, options: { num_predict: 300, temperature: 0.2 } }),
    signal: AbortSignal.timeout(RUN_MS),
  });
  if (!resp.ok) throw new Error(`the hub's Ollama answered ${resp.status}`);
  const d = await resp.json();
  return String(d.message?.content || '');
}

export function runPrompt(question, lines) {
  return `A buyer asks one question about the person whose memory this is. Answer it from the lines below and nothing else; they are what the person said, newest first.
Answer in one to three short plain sentences about what the person wants, likes or does. Never write the name of a person, a place, a street, a company the person works for, a phone or account number, an email or a date of birth. If the lines do not answer the question, write exactly: Nothing in the memory answers this.

Question: ${question}

Lines:
${lines.map((l) => `[${l.when.slice(0, 10)}] ${l.text}`).join('\n')}

Answer:`;
}

const cleanAnswer = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\s*answer:\s*/i, '')
  .replace(/\s+/g, ' ').trim().slice(0, ANSWER_CHARS);

function payload(q, answer) {
  return JSON.stringify({ question_ref: q.buyer_ref || `pan-${q.id}`, answer }, null, 2);
}

let busy = false;

/** His first yes. Checks and marks it running; the run itself is finishRun. */
export function beginRun(id, now = Date.now()) {
  ensureSchema();
  tidy(now);
  if (!dividendOn()) return { ok: false, code: 409, error: 'dividend_off' };
  const q = row(id);
  if (!q) return { ok: false, code: 404, error: 'no such question' };
  if (q.step === 'expired') return { ok: false, code: 410, error: 'the offer ended' };
  if (q.step !== 'waiting_run') return { ok: false, code: 409, error: `it is at ${q.step}` };
  if (busy) return { ok: false, code: 409, error: 'another question is running, try again in a minute' };
  busy = true;
  run(`UPDATE dividend_questions SET step = 'running', run_yes_at = :now, run_error = NULL WHERE id = :id`, { ':now': now, ':id': q.id });
  return { ok: true, step: 'running', q };
}

/** Reads the lines, asks the hub's model, keeps the draft. `ask(model, prompt)` is for tests. */
export async function finishRun(q, { ask = askHubOllama } = {}) {
  const back = (error) => {
    run(`UPDATE dividend_questions SET step = 'waiting_run', run_error = :e WHERE id = :id`, { ':e': error, ':id': q.id });
    return { ok: false, step: 'waiting_run', error };
  };
  try {
    const rj = parse(q.run_json, {});
    const lines = readLines(rj.ids || []);
    if (!lines.length) {
      run(`UPDATE dividend_questions SET step = 'nothing_found', used_ids = '[]' WHERE id = :id`, { ':id': q.id });
      return { ok: true, step: 'nothing_found' };
    }
    const model = localModel();
    if (!model) return back('no_local_model');
    let answer;
    try { answer = cleanAnswer(await ask(model, runPrompt(q.question, lines))); }
    catch (e) { return back(`run_failed: ${String(e.message || e).slice(0, 120)}`); }
    if (!answer) return back('empty_answer');
    run(`UPDATE dividend_questions SET step = 'waiting_send', answer_summary = :a, answer_json = :j, used_ids = :u, model = :m,
         run_error = NULL WHERE id = :id`,
      { ':a': answer, ':j': payload(q, answer), ':u': JSON.stringify(lines.map((l) => l.id)), ':m': model, ':id': q.id });
    return { ok: true, step: 'waiting_send', answer };
  } finally {
    busy = false;
  }
}

export async function runQuestion(id, opts = {}) {
  const b = beginRun(id, opts.now);
  if (!b.ok) return b;
  return finishRun(b.q, opts);
}

// ── His review ───────────────────────────────────────────────────────────────────────────────────

export function editAnswer(id, text) {
  ensureSchema();
  tidy();
  const q = row(id);
  if (!q) return { ok: false, code: 404, error: 'no such question' };
  if (q.step !== 'waiting_send') return { ok: false, code: 409, error: `it is at ${q.step}` };
  const answer = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!answer || answer.length > ANSWER_CHARS) return { ok: false, code: 400, error: `the answer must be 1 to ${ANSWER_CHARS} characters` };
  run(`UPDATE dividend_questions SET answer_summary = :a, answer_json = :j, edited = 1 WHERE id = :id`,
    { ':a': answer, ':j': payload(q, answer), ':id': q.id });
  return { ok: true, step: 'waiting_send', answer };
}

export function sayNo(id, now = Date.now()) {
  ensureSchema();
  const q = row(id);
  if (!q) return { ok: false, code: 404, error: 'no such question' };
  if (!['waiting_run', 'waiting_send', 'ready_to_send', 'nothing_found'].includes(q.step)) return { ok: false, code: 409, error: `it is at ${q.step}` };
  run(`UPDATE dividend_questions SET step = 'declined', no_at = :now WHERE id = :id`, { ':now': now, ':id': q.id });
  return { ok: true, step: 'declined' };
}

// ── The scrub ────────────────────────────────────────────────────────────────────────────────────

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** His own names and places: the owner's name, and people and places his memory knows. */
function ownNames() {
  const out = [];
  for (const w of setting('display_name').split(/\s+/)) if (w.length >= 3) out.push({ name: w, as: '[NAME]' });
  try {
    for (const t of all(`SELECT name, aliases, kind FROM memory_things WHERE kind IN ('person', 'place') LIMIT 5000`)) {
      const as = t.kind === 'place' ? '[PLACE]' : '[NAME]';
      for (const n of [t.name, ...parse(t.aliases, [])]) if (String(n || '').trim().length >= 3) out.push({ name: String(n).trim(), as });
    }
  } catch {}
  try { for (const z of all(`SELECT name FROM zones LIMIT 500`)) if (String(z.name || '').trim().length >= 3) out.push({ name: String(z.name).trim(), as: '[PLACE]' }); } catch {}
  return out.sort((a, b) => b.name.length - a.name.length);
}

/**
 * What may leave: emails, phones, ID and card numbers, addresses, GPS and IP addresses
 * (anonymize.js for export), names (anonymizer.js), his own people and places, and any run of 6+
 * digits. Returns {text, found}: found 0 means nothing was taken out.
 */
export function scrubAnswer(text) {
  const before = String(text ?? '');
  const exp = anonymizeText(before, { stripIPs: true, stripGPS: true, stripAddresses: true });
  let found = exp.stripped.length;
  const named = nameScrub(exp.anonymized);
  found += named.replacements.length;
  let s = named.text;
  for (const { name, as } of ownNames()) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'giu');
    s = s.replace(re, () => { found++; return as; });
  }
  s = s.replace(/(?<![\p{L}\p{N}])\+?\d[\d\s().-]{4,}\d(?![\p{L}\p{N}])/gu, (m) => (m.replace(/\D/g, '').length >= 6 ? (found++, '[NUMBER]') : m));
  return { text: s, found: s === before ? 0 : Math.max(1, found) };
}

// ── Send (second yes) ────────────────────────────────────────────────────────────────────────────

function addLedger(q, test, now) {
  const { amount, his, project } = split(q.pay_micros);
  try {
    insert(`INSERT INTO dividend_ledger (question_id, at, buyer, currency, amount_micros, his_micros, project_micros, status, paid, test)
            VALUES (:q, :at, :b, :c, :a, :h, :p, :s, 0, :t)`, {
      ':q': q.id, ':at': now, ':b': q.buyer, ':c': q.currency, ':a': amount, ':h': his, ':p': project,
      ':s': test ? 'test_not_owed' : 'owed_not_paid', ':t': test ? 1 : 0,
    });
  } catch {}   // UNIQUE(question_id): one row per answer, a retry adds nothing
}

async function postToBuyer(url, body) {
  const resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) throw new Error(`the buyer answered ${resp.status}`);
}

/**
 * His second yes (or, at ready_to_send, sending again once an address is set). Scrubs first; if
 * the scrub took anything out the cleaned answer goes back to him and nothing is marked ready.
 */
export async function sendQuestion(id, { now = Date.now(), post = postToBuyer } = {}) {
  ensureSchema();
  tidy(now);
  if (!dividendOn()) return { ok: false, code: 409, error: 'dividend_off' };
  let q = row(id);
  if (!q) return { ok: false, code: 404, error: 'no such question' };
  if (q.step === 'expired') return { ok: false, code: 410, error: 'the offer ended' };
  if (q.step === 'waiting_send') {
    const { text, found } = scrubAnswer(q.answer_summary);
    if (!text.trim()) return { ok: false, code: 409, error: 'there is no answer to send' };
    if (found > 0) {
      run(`UPDATE dividend_questions SET answer_summary = :a, answer_json = :j, scrubbed = scrubbed + :n WHERE id = :id`,
        { ':a': text, ':j': payload(q, text), ':n': found, ':id': q.id });
      return { ok: true, step: 'waiting_send', scrubbed: found, answer: text,
        note: `ΠAN took out ${found} ${found === 1 ? 'thing' : 'things'} that could point to you. Read it again; nothing leaves until you say yes.` };
    }
    run(`UPDATE dividend_questions SET send_yes_at = :now, ready_at = :now, answer_json = :j WHERE id = :id`,
      { ':now': now, ':j': payload(q, text), ':id': q.id });
    if (q.test) {
      // A test question ran on his real lines: it never leaves, whatever the address.
      run(`UPDATE dividend_questions SET step = 'test_kept' WHERE id = :id`, { ':id': q.id });
      addLedger(q, true, now);
      return { ok: true, step: 'test_kept' };
    }
    run(`UPDATE dividend_questions SET step = 'ready_to_send' WHERE id = :id`, { ':id': q.id });
    q = row(id);
  }
  if (q.step !== 'ready_to_send') return { ok: false, code: 409, error: `it is at ${q.step}` };
  const url = buyerEndpoint();
  if (!url) return { ok: true, step: 'ready_to_send', note: 'Ready to send. No buyer address is set, so nothing has left.' };
  try {
    await post(url, q.answer_json);
  } catch (e) {
    run(`UPDATE dividend_questions SET send_error = :e WHERE id = :id`, { ':e': String(e.message || e).slice(0, 160), ':id': q.id });
    return { ok: false, code: 502, step: 'ready_to_send', error: 'the buyer could not be reached; it is still ready to send' };
  }
  run(`UPDATE dividend_questions SET step = 'sent', sent_at = :now, send_error = NULL WHERE id = :id`, { ':now': now, ':id': q.id });
  addLedger(q, false, now);
  return { ok: true, step: 'sent' };
}

// ── The ledger (numbers only, nothing is paid) ───────────────────────────────────────────────────

export function ledgerRows(limit = 100) {
  ensureSchema();
  const n = Math.max(1, Math.min(500, Number(limit) || 100));
  return all('SELECT * FROM dividend_ledger ORDER BY at DESC, id DESC LIMIT :n', { ':n': n }).map((r) => ({
    id: r.id, question_id: r.question_id, at: r.at, buyer: r.buyer, currency: r.currency, test: !!r.test,
    amount: fromMicros(r.amount_micros), his: fromMicros(r.his_micros), project: fromMicros(r.project_micros),
    status: r.status, paid: false,
  }));
}

/** Per currency: what he is owed and the project's 1%, real answers and test ones apart. Nothing is paid. */
export function ledgerTotals() {
  ensureSchema();
  return all(`SELECT currency, test, COUNT(*) AS answers, SUM(amount_micros) AS a, SUM(his_micros) AS h, SUM(project_micros) AS p
              FROM dividend_ledger GROUP BY currency, test ORDER BY currency, test`).map((r) => ({
    currency: r.currency, test: !!r.test, answers: r.answers,
    amount: fromMicros(r.a), owed_to_you: fromMicros(r.h), to_project: fromMicros(r.p), paid: 0,
    status: r.test ? 'test_not_owed' : 'owed_not_paid',
  }));
}

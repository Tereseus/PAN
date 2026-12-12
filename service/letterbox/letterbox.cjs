// The letter box: where friends' hubs leave letters (the owner, 2026-12-12; docs/PEOPLE-PLAN.md
// rule 5, board 1398). pan-link lets a friend's hub reach this and nothing else (pan-link/friend.go).
//
// It is kept small and shut in on purpose. It reads no memory and no database, runs nothing and
// imports nothing but Node itself. It is started under Node's permission model (see START below):
// it may read only this file and write only its own folder, and it cannot start a program, a
// worker or an addon. A letter is stored as words, never acted on; ΠAN reads the inbox folder and
// says "Sam says ..." (rule 2).
//
//   node --permission --allow-fs-read=<this file> --allow-fs-read=<dir> --allow-fs-write=<dir>
//        --disallow-code-generation-from-strings letterbox.cjs
//   env: LETTER_DIR (its folder), LETTER_SECRET (pan-link's, 16+ chars; else <LETTER_DIR>/.secret), LETTER_PORT (7812)
//
// Folder: inbox/ (one file per letter), paused/ (friends over their limit), notices/ (for the
// owner: who was paused and why).

'use strict';
const http = require('http');
const fs = require('fs');
const p = require('path');
const crypto = require('crypto');

const DIR = process.env.LETTER_DIR;
// The secret pan-link sends with each letter: LETTER_SECRET, or the file the launcher made
// (<LETTER_DIR>/.secret, which pan-link reads too).
const SECRET = process.env.LETTER_SECRET || (() => { try { return fs.readFileSync(p.join(DIR || '.', '.secret'), 'utf8').trim(); } catch { return ''; } })();
const PORT = Number(process.env.LETTER_PORT) || 7812;

// What one friend may send: letters per hour and per day, the longest letter. Over either count
// the friend is paused for a day and the owner is told; nothing more is taken from it until then.
const LIMITS = { perHour: 30, perDay: 200, maxBody: 64 * 1024, maxText: 4000, pauseMs: 24 * 3600_000 };
// The kinds of letter. Anything else is refused. Each is words or an offer for the person to
// decide on, never an order.
const KINDS = new Set(['words', 'offer', 'answer', 'keys', 'cut']);

function sameSecret(a) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(SECRET);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const sent = new Map();   // friend id -> times of its letters in the last day
function overLimit(friend, now) {
  const times = (sent.get(friend) || []).filter((t) => now - t < 24 * 3600_000);
  sent.set(friend, times);
  const lastHour = times.filter((t) => now - t < 3600_000).length;
  if (lastHour >= LIMITS.perHour) return `more than ${LIMITS.perHour} letters in an hour`;
  if (times.length >= LIMITS.perDay) return `more than ${LIMITS.perDay} letters in a day`;
  return null;
}

function pausedUntil(friend) {
  try { return JSON.parse(fs.readFileSync(p.join(DIR, 'paused', `${friend}.json`), 'utf8')).until || 0; } catch { return 0; }
}

function writeNew(sub, name, obj) {
  const f = p.join(DIR, sub, name);
  fs.writeFileSync(f + '.part', JSON.stringify(obj));
  fs.renameSync(f + '.part', f);
}

function answer(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/** Pure: the letter as stored, or a reason it is refused. */
function readLetter(body) {
  let j;
  try { j = JSON.parse(body); } catch { return { no: 'not a letter' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { no: 'not a letter' };
  const kind = String(j.kind || 'words');
  if (!KINDS.has(kind)) return { no: 'unknown kind of letter' };
  const text = typeof j.text === 'string' ? j.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') : '';
  if (text.length > LIMITS.maxText) return { no: 'letter too long' };
  // An offer or an answer may carry a small plain object (what is offered, what came back); it is
  // kept as data for ΠAN to put to the person, never run.
  let data = null;
  if (j.data !== undefined) {
    const s = JSON.stringify(j.data);
    if (s.length > 16 * 1024) return { no: 'letter too long' };
    data = JSON.parse(s);
  }
  if (!text && data === null) return { no: 'an empty letter' };
  return { letter: { kind, text, data, sent_at: typeof j.sent_at === 'string' ? j.sent_at.slice(0, 40) : null } };
}

function handle(req, res) {
  if (req.method === 'GET' && req.url === '/health') return answer(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/letter') return answer(res, 404, { error: 'no' });
  if (!sameSecret(req.headers['x-pan-letter-secret'])) return answer(res, 403, { error: 'no' });
  const friend = String(req.headers['x-pan-friend'] || '');
  const name = String(req.headers['x-pan-friend-name'] || '').slice(0, 80);
  if (!/^[a-z0-9]{6,40}$/i.test(friend)) return answer(res, 400, { error: 'no friend' });
  const now = Date.now();
  if (pausedUntil(friend) > now) return answer(res, 429, { error: 'paused' });
  let size = 0;
  const parts = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > LIMITS.maxBody) { answer(res, 413, { error: 'letter too long' }); req.destroy(); return; }
    parts.push(c);
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    const over = overLimit(friend, now);
    if (over) {
      const until = now + LIMITS.pauseMs;
      writeNew('paused', `${friend}.json`, { friend, name, until, why: over });
      writeNew('notices', `${now}-${friend}.json`, { at: new Date(now).toISOString(), friend, name, paused_until: new Date(until).toISOString(), why: over });
      return answer(res, 429, { error: 'paused' });
    }
    const r = readLetter(Buffer.concat(parts).toString('utf8'));
    if (r.no) return answer(res, 400, { error: r.no });
    sent.get(friend).push(now);
    const id = `${now}-${friend}-${crypto.randomBytes(4).toString('hex')}`;
    writeNew('inbox', `${id}.json`, { id, from: friend, from_name: name, received_at: new Date(now).toISOString(), ...r.letter });
    answer(res, 200, { ok: true, id });
  });
}

if (require.main === module) {
  if (!DIR || SECRET.length < 16) { console.error('letterbox: LETTER_DIR and LETTER_SECRET (16+ chars) are needed'); process.exit(2); }
  for (const sub of ['inbox', 'paused', 'notices']) fs.mkdirSync(p.join(DIR, sub), { recursive: true });
  const server = http.createServer(handle);
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  server.listen(PORT, '127.0.0.1', () => console.log(`letterbox on 127.0.0.1:${PORT}`));
}

module.exports = { readLetter, LIMITS, KINDS };

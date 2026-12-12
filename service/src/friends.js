// Friends' hubs (the owner, 2026-12-12; docs/PEOPLE-PLAN.md rule 5, board 1398).
//
// A friendship is two one-way links, each with its own key made for it. My hub makes a one time
// friend code (pan-link, kind friend: that key reaches only my letter box, pan-link/friend.go) and
// I share it as a link. Their ΠAN pairs with it, which gives them a way to leave me letters, and
// sends a code of its own back as its first letter, so my ΠAN pairs with theirs the same way.
// Both sides then show the same 6 digits, worked out from my hub's key and the id my hub gave
// their key; a link someone caught and passed on with their own hub's code inside gives other
// digits. Nothing is sent to a friend before both have said the digits match.
//
// On disk, per friend: <friends dir>/<id>/client.json (my key on their hub, from pan-link pair)
// and friend.json (port, name, ids, digits, confirmed). `pan-link friends` serves each on its port.

import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync, rmSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { createHash, randomBytes } from 'crypto';
import { execFile } from 'child_process';
import { getDataDir } from './platform.js';

export const FRIEND_TTL_MIN = 24 * 60;          // a friend link works for a day, once
export const SHARE_BASE = 'https://thepanproject.com/add#';
// Local ports for friendships' links (127.0.0.1 only). PAN_FRIEND_PORT_FIRST moves them, for a test
// of two hubs on one computer.
const portFirst = () => Number(process.env.PAN_FRIEND_PORT_FIRST) || 7830;

export function friendsDir() { return process.env.PAN_FRIENDS_DIR || join(getDataDir(), 'friends'); }
export function lettersDir() { return process.env.PAN_LETTERS_DIR || join(getDataDir(), 'letters'); }

/** Pure: the 6 digits both sides show, from the inviting hub's key and the id it gave the friend. */
export function friendDigits(hubKey, deviceId) {
  const h = createHash('sha256').update(`pan-friend|${hubKey}|${deviceId}`).digest();
  const n = h.readUInt32BE(0) % 1_000_000;
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

/** Pure: the link to share. The code rides after the #, which a browser never sends to a website. */
export function shareLink(code, fromName) {
  const body = Buffer.from(JSON.stringify({ v: 1, code, from: String(fromName || '').slice(0, 60) })).toString('base64url');
  return SHARE_BASE + body;
}

/** Pure: what a shared link holds, or null. */
export function readShareLink(link) {
  const s = String(link || '').trim();
  const i = s.indexOf('#');
  if (i < 0 || !s.slice(0, i + 1).startsWith('https://thepanproject.com/add')) return null;
  try {
    const j = JSON.parse(Buffer.from(s.slice(i + 1), 'base64url').toString('utf8'));
    if (j?.v !== 1 || typeof j.code !== 'string' || !j.code.startsWith('pan://pair?')) return null;
    return { code: j.code, from: String(j.from || '').slice(0, 60) };
  } catch { return null; }
}

/** Pure: the inviting hub's public key (standard base64, as pan-link writes it) in a pan://pair code. */
export function hubKeyOf(code) {
  try {
    const h = new URL(code.replace(/^pan:\/\//, 'http://x/')).searchParams.get('h') || '';
    return h ? Buffer.from(h, 'base64url').toString('base64') : '';
  } catch { return ''; }
}

export function listFriends(dir = friendsDir()) {
  let names = [];
  try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  return names.map((id) => {
    try { return { id, ...JSON.parse(readFileSync(join(dir, id, 'friend.json'), 'utf8')) }; } catch { return null; }
  }).filter(Boolean);
}

export function saveFriend(id, info, dir = friendsDir()) {
  const f = join(dir, id, 'friend.json');
  writeFileSync(f + '.part', JSON.stringify(info, null, 2));
  renameSync(f + '.part', f);
}

function freePort(dir) {
  const used = new Set(listFriends(dir).map((f) => f.port));
  for (let p = portFirst(); p < portFirst() + 170; p++) if (!used.has(p)) return p;
  throw new Error('no free port for another friend');
}

// pan-link: PAN_LINK_EXE (an installed PAN's launcher sets it), else beside the data folder
// (<PAN>\data and <PAN>\pan-link, as a hub set up by hand has them; PAN may run as SYSTEM there,
// so LOCALAPPDATA would be the wrong person's).
function linkExe() {
  if (process.env.PAN_LINK_EXE) return process.env.PAN_LINK_EXE;
  return join(dirname(getDataDir()), 'pan-link', process.platform === 'win32' ? 'pan-link.exe' : 'pan-link');
}

/** pan-link pair into a new friend folder. Resolves the client state it wrote. */
export function pairWith(code, myName, { dir = friendsDir(), exe = linkExe() } = {}) {
  const id = 'f' + randomBytes(5).toString('hex');
  const folder = join(dir, id);
  mkdirSync(folder, { recursive: true });
  return new Promise((resolve, reject) => {
    execFile(exe, ['pair', '--data', folder, '--code', code, '--name', String(myName || 'ΠAN').slice(0, 40)],
      { windowsHide: true, timeout: 60_000 }, (err, _out, errOut) => {
        if (err || !existsSync(join(folder, 'client.json'))) {
          rmSync(folder, { recursive: true, force: true });
          return reject(new Error((String(errOut || '').trim().split('\n').pop() || err?.message || 'pairing failed').replace(/^.*pan-link: /, '')));
        }
        resolve({ id, folder, client: JSON.parse(readFileSync(join(folder, 'client.json'), 'utf8')) });
      });
  });
}

/**
 * Accepting a friend's link: pair with their hub (my letters to them), note the friend, and give
 * the digits to compare. Nothing is sent until the owner says the digits match (confirmFriend).
 */
export async function acceptLink(link, myName, opts = {}) {
  const got = readShareLink(link);
  if (!got) throw new Error('that is not a ΠAN friend link');
  const dir = opts.dir || friendsDir();
  const port = freePort(dir);
  const { id, client } = await pairWith(got.code, myName, { ...opts, dir });
  const info = {
    name: got.from || client.hub_name || 'a friend', port, added: new Date().toISOString(),
    their_hub_key: client.hub_key, my_id_on_them: client.device_id,
    digits: friendDigits(client.hub_key, client.device_id),
    confirmed: false, invited_by_them: true,
  };
  saveFriend(id, info, dir);
  return { id, ...info };
}

/** The owner said the digits match: from now on letters may go to this friend. */
export function confirmFriend(id, dir = friendsDir()) {
  const f = listFriends(dir).find((x) => x.id === id);
  if (!f) return null;
  const { id: _, ...info } = f;
  info.confirmed = true;
  saveFriend(id, info, dir);
  return { id, ...info };
}

/** A letter to a friend, through this friendship's own link. Only once confirmed. */
export async function sendLetter(id, letter, dir = friendsDir()) {
  const f = listFriends(dir).find((x) => x.id === id);
  if (!f) throw new Error('no such friend');
  if (!f.confirmed && letter.kind !== 'keys') throw new Error('the 6 digits have not been checked yet');
  const r = await fetch(`http://127.0.0.1:${f.port}/letter`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...letter, sent_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `their hub answered ${r.status}`);
  return body;
}

/** Letters in the box, newest first, as stored (words, never orders). */
export function inbox({ limit = 50, dir = lettersDir() } = {}) {
  let files = [];
  try { files = readdirSync(join(dir, 'inbox')).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, limit); } catch {}
  return files.map((f) => { try { return JSON.parse(readFileSync(join(dir, 'inbox', f), 'utf8')); } catch { return null; } }).filter(Boolean);
}

/** Who was paused for sending too much, for the owner. */
export function notices({ dir = lettersDir() } = {}) {
  let files = [];
  try { files = readdirSync(join(dir, 'notices')).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 20); } catch {}
  return files.map((f) => { try { return JSON.parse(readFileSync(join(dir, 'notices', f), 'utf8')); } catch { return null; } }).filter(Boolean);
}

/** My side of a friendship goes: my key on their hub is dropped here (their hub drops it by RemoveDevice). */
export function forgetFriendFolder(id, dir = friendsDir()) {
  if (!/^f[0-9a-f]{10}$/.test(id)) throw new Error('bad friend id');
  rmSync(join(dir, id), { recursive: true, force: true });
}

// ---- making a link, and the first letters that finish a friendship ----

function invitesFile(dir) { return join(dir, 'invites.json'); }
function readInvites(dir) { try { return JSON.parse(readFileSync(invitesFile(dir), 'utf8')); } catch { return []; } }
function writeInvites(dir, list) {
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  writeFileSync(invitesFile(dir), JSON.stringify(list.filter((i) => Date.parse(i.expires) > now), null, 2));
}

/**
 * A one time friend link (a day, one use). callAdmin: routes/link.js callAdmin. for_friend: when
 * this code goes back to someone whose link I accepted (their side of the friendship), their id.
 */
export async function createInvite(myName, callAdmin, { dir = friendsDir(), forFriend = null } = {}) {
  const { status, body } = await callAdmin('/admin/pair', { method: 'POST', body: { name: '', kind: 'friend', ttl_minutes: FRIEND_TTL_MIN } });
  if (status !== 200 || typeof body?.uri !== 'string') throw new Error(body?.error || 'PAN Link made no code');
  // A pan-link from before friends ignores kind and would make a code for a full device: refused.
  if (body.kind !== 'friend') throw new Error('PAN Link here is too old for friends; it needs an update first');
  const invite = { id: 'i' + randomBytes(5).toString('hex'), device_ip: body.device_ip, hub_key: hubKeyOf(body.uri), expires: body.expires, for_friend: forFriend };
  writeInvites(dir, [...readInvites(dir), invite]);
  // My hub's own key, kept for the digits of friendships that finish after this code has expired.
  if (invite.hub_key) writeFileSync(join(dir, 'me.json'), JSON.stringify({ hub_key: invite.hub_key }));
  return { invite, code: body.uri, link: shareLink(body.uri, myName) };
}

/** After accepting a link: my own code goes back as the first letter, so their ΠAN pairs with mine. */
export async function sendCodeBack(friendId, myName, callAdmin, dir = friendsDir()) {
  const { invite, code } = await createInvite(myName, callAdmin, { dir, forFriend: friendId });
  return sendLetter(friendId, { kind: 'keys', text: 'my side of the friendship', data: { code, invite: invite.id } }, dir);
}

/**
 * The 'keys' letters that finish a friendship, read from the inbox (they are never shown as words):
 *   { code, invite }  their code for my side, after they accepted my link: pair with it, and say so.
 *   { paired, invite } they paired with the code I sent back: note which key on my hub is theirs.
 * A 'keys' letter only counts from a key my hub let in through one of my own friend codes; every
 * friend key there came that way. Returns what changed, for the log.
 */
export async function handleKeysLetters(myName, { dir = friendsDir(), letters = lettersDir(), pair = pairWith } = {}) {
  const done = [];
  for (const fr of listFriends(dir).filter((x) => x.owe_paired !== undefined)) {
    try {
      await sendLetter(fr.id, { kind: 'keys', text: 'paired', data: { paired: true, invite: fr.owe_paired } }, dir);
      const { id, owe_paired: _, ...info } = fr;
      saveFriend(id, info, dir);
      done.push(`told ${fr.name} this side is paired`);
    } catch {}
  }
  const inboxDir = join(letters, 'inbox');
  let files = [];
  try { files = readdirSync(inboxDir).filter((f) => f.endsWith('.json')).sort(); } catch { return done; }
  for (const f of files) {
    let l;
    try { l = JSON.parse(readFileSync(join(inboxDir, f), 'utf8')); } catch { continue; }
    if (l.kind !== 'keys') continue;
    const handled = join(letters, 'handled');
    mkdirSync(handled, { recursive: true });
    try {
      const d = l.data || {};
      const friends = listFriends(dir);
      if (typeof d.code === 'string' && d.code.startsWith('pan://pair?') && !friends.some((x) => x.their_device_on_me === l.from)) {
        // They accepted my link and sent their code: my letters to them go through it.
        const port = freePort(dir);
        const { id, client } = await pair(d.code, myName, { dir });
        let myKey = '';
        try { myKey = JSON.parse(readFileSync(join(dir, 'me.json'), 'utf8')).hub_key || ''; } catch {}
        const info = {
          name: l.from_name || client.hub_name || 'a friend', port, added: new Date().toISOString(),
          their_hub_key: client.hub_key, my_id_on_them: client.device_id, their_device_on_me: l.from,
          digits: friendDigits(myKey, l.from), confirmed: false, invited_by_them: false,
        };
        // Their ΠAN learns which key on its hub is mine from this note; it goes out on a later round
        // if this friendship's link is not up yet (pan-link friends picks a new one up within 20 s).
        info.owe_paired = String(d.invite || '');
        saveFriend(id, info, dir);
        done.push(`paired back with ${info.name}`);
      } else if (d.paired) {
        const inv = readInvites(dir).find((i) => i.id === String(d.invite || ''));
        const fr = inv?.for_friend && friends.find((x) => x.id === inv.for_friend);
        if (fr && !fr.their_device_on_me) {
          const { id, ...info } = fr;
          saveFriend(id, { ...info, their_device_on_me: l.from }, dir);
          writeInvites(dir, readInvites(dir).filter((i) => i.id !== inv.id));
          done.push(`${fr.name} can now leave letters here`);
        }
      }
    } catch (e) { done.push(`a keys letter from ${l.from_name || l.from} could not be used: ${e.message}`); }
    try { renameSync(join(inboxDir, f), join(handled, f)); } catch {}
  }
  return done;
}

// ---- saying new letters ----

/**
 * New word letters, said on the owner's phone as "<name> says: ...". addNote: phone-notes.js
 * addNote (a note of type 'speak' is read out and shown). The ids already said are kept in
 * <letters>/said.json, so a restart does not say a letter twice. Letters from a friendship the owner
 * has not checked the digits of yet are held until then. Returns how many were said.
 */
export function announceNewLetters(addNote, { dir = friendsDir(), letters = lettersDir(), now = Date.now() } = {}) {
  const saidFile = join(letters, 'said.json');
  let said = [];
  try { said = JSON.parse(readFileSync(saidFile, 'utf8')); } catch {}
  const seen = new Set(said);
  const confirmed = new Map(listFriends(dir).filter((f) => f.confirmed && f.their_device_on_me).map((f) => [f.their_device_on_me, f]));
  let n = 0;
  for (const l of inbox({ limit: 50, dir: letters }).reverse()) {
    if (seen.has(l.id) || !SAID_KINDS.has(l.kind)) continue;
    const f = confirmed.get(l.from);
    if (!f) continue;
    const name = f.name || l.from_name || 'A friend';
    const text = l.kind === 'cut' ? `${name} ended the friendship.`
      : l.kind === 'offer' ? offerLine(name, readOffer(l.data))
      : l.kind === 'answer' ? answerLine(name, l.data, readSent(dir, f.id))
      : `${name} says: ${String(l.text || '').trim()}${/[.!?]$/.test(String(l.text || '').trim()) ? '' : '.'}`;
    if (!text) { said.push(l.id); seen.add(l.id); continue; }
    addNote({ type: 'speak', title: `${name} says`, body: text, data: { kind: 'friend_letter', friend: f.id, letter: l.id } }, { keepMs: 24 * 3600_000, now });
    said.push(l.id); seen.add(l.id); n++;
  }
  if (n) writeFileSync(saidFile, JSON.stringify(said.slice(-500)));
  return n;
}

// ---- job offers (board 1396) ----
//
// A friend's hub may ask whether my computer can run a job for them (a look for their game, say),
// and I may ask theirs. The offer is a letter: what the job is, about how long, and what it needs. It
// is only words and numbers for the owner to say yes or no to; nothing in it is run, and the job's
// own files never come in a letter. A yes is kept with the offer, for the job runner to find (the
// runner itself, in a sandbox that never reaches the real computer, is not built yet). An offer
// lasts until its `until` (at most a week), then a yes can no longer be given.

const SAID_KINDS = new Set(['words', 'cut', 'offer', 'answer']);
export const OFFER_LIMITS = { whatMax: 200, minutesMax: 24 * 60, ramMax: 64, diskMax: 200, daysMax: 7 };

const num = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : null);

/** Pure: an offer's job as it may be shown, or null when it is not one. Unknown fields are dropped. */
export function readOffer(data, now = Date.now()) {
  const d = data && typeof data === 'object' ? data : null;
  const j = d?.job && typeof d.job === 'object' ? d.job : null;
  if (!j || typeof d.offer_id !== 'string' || !/^o[0-9a-f]{12}$/.test(d.offer_id)) return null;
  const what = String(j.what || '').replace(/\s+/g, ' ').trim().slice(0, OFFER_LIMITS.whatMax);
  const minutes = num(j.minutes, 1, OFFER_LIMITS.minutesMax);
  if (!what || minutes == null) return null;
  const latest = now + OFFER_LIMITS.daysMax * 24 * 3600_000;
  const until = Math.min(latest, Number.isFinite(Date.parse(j.until)) ? Date.parse(j.until) : now + 24 * 3600_000);
  return {
    offer_id: d.offer_id, what, minutes, gpu: j.gpu === true,
    ram_gb: num(j.ram_gb, 0, OFFER_LIMITS.ramMax) ?? 0, disk_gb: num(j.disk_gb, 0, OFFER_LIMITS.diskMax) ?? 0,
    until: new Date(until).toISOString(),
  };
}

/** Pure: the line said on the owner's phone for an offer that came in ('' for a bad one). */
export function offerLine(name, o) {
  if (!o) return '';
  const what = /[.!?]$/.test(o.what) ? o.what.slice(0, -1) : o.what;
  const time = o.minutes >= 90 ? `about ${Math.round(o.minutes / 60)} hours` : `about ${o.minutes} minutes`;
  return `${name} asks if your computer can run a job for them: ${what}. It takes ${time}${o.gpu ? ' and uses the graphics card' : ''}. You can say yes or no in Friends' ΠANs.`;
}

/** Pure: the line said when a friend answers one of my offers ('' when it is not one of mine). */
export function answerLine(name, data, sent) {
  const o = (sent || []).find((x) => x.offer_id === data?.offer_id);
  if (!o) return '';
  return data.yes === true ? `${name} said yes to your job: ${o.what}.` : `${name} said no to your job: ${o.what}.`;
}

function readSent(dir, friendId) {
  try { return JSON.parse(readFileSync(join(dir, friendId, 'offers-sent.json'), 'utf8')); } catch { return []; }
}
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f + '.part', JSON.stringify(v, null, 2)); renameSync(f + '.part', f); }

/** Ask a friend's hub whether it can run a job. Returns the offer as sent. */
export async function sendOffer(friendId, job, { dir = friendsDir(), send = sendLetter, now = Date.now() } = {}) {
  const offer_id = 'o' + randomBytes(6).toString('hex');
  const o = readOffer({ offer_id, job }, now);
  if (!o) throw new Error('an offer needs what the job is and about how many minutes it takes');
  const { offer_id: _, ...shown } = o;
  await send(friendId, { kind: 'offer', text: o.what, data: { offer_id, job: shown } }, dir);
  const sent = readSent(dir, friendId).filter((x) => Date.parse(x.until) > now - 30 * 24 * 3600_000);
  sent.push({ ...o, sent_at: new Date(now).toISOString(), answer: null });
  writeJson(join(dir, friendId, 'offers-sent.json'), sent);
  return o;
}

function readAnswers(letters) { try { return JSON.parse(readFileSync(join(letters, 'offer-answers.json'), 'utf8')); } catch { return {}; } }

/**
 * Offers friends sent me, newest first, each with the friend and my answer: { yes, at } or null.
 * Only from friendships whose digits I checked. Expired ones say so.
 */
export function offersIn({ dir = friendsDir(), letters = lettersDir(), now = Date.now() } = {}) {
  const confirmed = new Map(listFriends(dir).filter((f) => f.confirmed && f.their_device_on_me).map((f) => [f.their_device_on_me, f]));
  const answers = readAnswers(letters);
  const out = [];
  for (const l of inbox({ limit: 200, dir: letters })) {
    if (l.kind !== 'offer') continue;
    const f = confirmed.get(l.from);
    const o = f && readOffer(l.data, Date.parse(l.received_at || l.sent_at) || now);
    if (!o || out.some((x) => x.offer_id === o.offer_id && x.friend === f.id)) continue;
    out.push({ ...o, friend: f.id, friend_name: f.name, expired: Date.parse(o.until) <= now, answer: answers[`${f.id}:${o.offer_id}`] || null });
  }
  return out;
}

/** My yes or no to a friend's offer: kept here and sent back to them. */
export async function answerOffer(friendId, offerId, yes, { dir = friendsDir(), letters = lettersDir(), send = sendLetter, now = Date.now() } = {}) {
  const o = offersIn({ dir, letters, now }).find((x) => x.friend === friendId && x.offer_id === offerId);
  if (!o) throw new Error('no such offer');
  if (o.expired && yes) throw new Error('that offer has run out');
  await send(friendId, { kind: 'answer', text: yes ? 'yes' : 'no', data: { offer_id: offerId, yes: !!yes } }, dir);
  const answers = readAnswers(letters);
  answers[`${friendId}:${offerId}`] = { yes: !!yes, at: new Date(now).toISOString() };
  writeJson(join(letters, 'offer-answers.json'), answers);
  return { ...o, answer: answers[`${friendId}:${offerId}`] };
}

/** My offers to friends with their answers (read from 'answer' letters), newest first. */
export function offersOut({ dir = friendsDir(), letters = lettersDir() } = {}) {
  const friends = listFriends(dir);
  const byDevice = new Map(friends.filter((f) => f.their_device_on_me).map((f) => [f.their_device_on_me, f]));
  const answers = new Map();
  for (const l of inbox({ limit: 200, dir: letters }).reverse()) {
    const f = l.kind === 'answer' && byDevice.get(l.from);
    if (f && typeof l.data?.offer_id === 'string') answers.set(`${f.id}:${l.data.offer_id}`, { yes: l.data.yes === true, at: l.received_at || l.sent_at || null });
  }
  const out = [];
  for (const f of friends) for (const o of readSent(dir, f.id)) out.push({ ...o, friend: f.id, friend_name: f.name, answer: answers.get(`${f.id}:${o.offer_id}`) || null });
  return out.sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
}

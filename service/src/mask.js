// Names of his people and towns swapped for stand-ins before a prompt leaves his machines, and put
// back in the reply (board 1129, merged with 1164; the owner decided a full scrub on Nov 28).
//
// anonymize.js already swaps emails, phone numbers, cards, IDs, map positions and street addresses.
// It never touched names, and a laid-out problem went to the smart model with his people and towns
// in it as said. Ideas from magpie (github.com/yetone/magpie, MIT), written here from scratch:
// - The same value always gets the same stand-in ("Person A"), so a cloud model's prompt cache
//   stays valid from turn to turn and the reply can be put back.
// - Values live in memory only, never written to disk or to a log.
// - Fail closed: if masking cannot run, the prompt is not sent (llm.js throws; the fallback chain
//   moves on to the next model, which is the hub's own when there is one).
// - A list of what was swapped, for the owner (GET /api/v1/privacy/swaps).
//
// The list is his own, not a guess: the people on his hub and their nicknames, the people he met
// with their own ΠAN, his contacts, his group names, his own name, the towns of the phone's last
// address, and the setting mask_extra (["a name", ...]) for anything else. A common-first-names
// guess (anonymizer.js, the dividend path) is not used here: it swapped words like "Will" and
// "May" and missed every name that is not English.
import { get, all } from './db.js';

const LIST_MS = 5 * 60_000;
const KEEP_SWAPS = 300;
// Names this short or this common are words first; swapping them would break plain sentences.
const TOO_COMMON = new Set(['will', 'may', 'june', 'april', 'august', 'mark', 'bill', 'rose', 'grace', 'hope', 'joy', 'faith', 'sky', 'summer', 'pan', 'home', 'work', 'mom', 'dad', 'mum', 'son', 'kid', 'kids', 'family', 'friends', 'team', 'all', 'everyone', 'guest', 'owner', 'admin', 'user', 'unknown']);

let list = null;            // { at, items: [{ value, kind }] } longest first
const standIns = new Map(); // lower-case value -> stand-in
const backMap = new Map();  // lower-case stand-in -> value as first seen
const counters = { person: 0, town: 0 };
const swaps = [];           // [{ at, kind, standIn, value, caller, model }]

const letters = (n) => { let s = ''; n += 1; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };

function rows(sql) {
  try { return all(sql) || []; }
  catch (e) { if (/no such (table|column)/i.test(String(e?.message))) return []; throw e; }
}
function one(sql) {
  try { return get(sql) || null; }
  catch (e) { if (/no such (table|column)/i.test(String(e?.message))) return null; throw e; }
}
const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const clean = (s) => String(s || '').replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();

/** The towns in a reverse-geocoded address: the parts with no digits that are not the street. */
export function townsOf(address) {
  const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
  // "Street 12, 54636 Town, Region, Country": the first part is the street; a part with a postcode
  // keeps its words.
  return parts.slice(1).map((p) => p.replace(/\b[\d-]{3,}\b/g, '').trim()).filter((p) => p.length >= 3 && !/\d/.test(p));
}

/** His people and places, built from what the hub holds. Throws when the database cannot be read. */
export function maskList(now = Date.now()) {
  if (list && now - list.at < LIST_MS) return list.items;
  const people = new Set();
  const towns = new Set();
  const add = (set, v) => {
    const s = clean(v);
    if (s.length < 3 || TOO_COMMON.has(s.toLowerCase())) return;
    set.add(s);
    // A full name is also swapped by its parts: "Maria Lopez" said as "Maria".
    for (const w of s.split(' ')) if (w.length >= 3 && !TOO_COMMON.has(w.toLowerCase()) && /^\p{Lu}/u.test(w)) set.add(w);
  };
  add(people, one(`SELECT value FROM settings WHERE key = 'display_name'`)?.value);
  for (const r of rows('SELECT display_name FROM users')) add(people, r.display_name);
  for (const names of Object.values(parse(one(`SELECT value FROM settings WHERE key = 'people_nicknames'`)?.value || '{}', {}) || {})) for (const n of names || []) add(people, n);
  for (const r of rows('SELECT name FROM met_people')) add(people, r.name);
  for (const r of rows('SELECT display_name FROM contacts')) add(people, r.display_name);
  for (const r of rows('SELECT name FROM people_groups')) add(people, r.name);
  const place = parse(one(`SELECT value FROM settings WHERE key = 'last_phone_place'`)?.value || 'null', null);
  for (const t of townsOf(place?.address)) add(towns, t);
  for (const v of parse(one(`SELECT value FROM settings WHERE key = 'mask_extra'`)?.value || '[]', []) || []) {
    if (typeof v === 'string') add(people, v);
    else if (v && typeof v.value === 'string') add(v.kind === 'town' ? towns : people, v.value);
  }
  const items = [...[...people].map((value) => ({ value, kind: 'person' })), ...[...towns].filter((t) => !people.has(t)).map((value) => ({ value, kind: 'town' }))]
    .sort((a, b) => b.value.length - a.value.length);
  list = { at: now, items };
  return items;
}

function standInFor(value, kind) {
  const k = value.toLowerCase();
  let s = standIns.get(k);
  if (!s) {
    s = `${kind === 'town' ? 'Town' : 'Person'} ${letters(counters[kind]++)}`;
    standIns.set(k, s);
    backMap.set(s.toLowerCase(), value);
  }
  return s;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * His people and towns in text swapped for stand-ins. { text, swapped } where swapped counts the
 * values. Throws when the list cannot be built: the caller must not send the text then.
 */
export function maskNames(text, { caller = '', model = '', now = Date.now(), items = null } = {}) {
  const src = String(text ?? '');
  const its = items || maskList(now);
  if (!src || !its.length) return { text: src, swapped: 0 };
  let out = src;
  let swapped = 0;
  for (const { value, kind } of its) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, 'giu');
    if (!re.test(out)) continue;
    re.lastIndex = 0;
    const s = standInFor(value, kind);
    out = out.replace(re, s);
    swapped++;
    swaps.push({ at: now, kind, standIn: s, value, caller, model });
    if (swaps.length > KEEP_SWAPS) swaps.shift();
  }
  return { text: out, swapped };
}

const STAND_IN = /\b(Person|Town) ([A-Z]{1,2})\b/gi;
/** Stand-ins in a reply put back to the real names. One the model made up is left as it is. */
export function unmaskNames(text) {
  if (!backMap.size) return String(text ?? '');
  return String(text ?? '').replace(STAND_IN, (m, kind, letter) => backMap.get(`${kind} ${letter}`.toLowerCase()) ?? m);
}

/**
 * Put back stand-ins in a stream of pieces. A stand-in split over two pieces ("Per" | "son A") is
 * held until it is whole, so a name is never spoken as "Person A".
 */
export async function* unmaskStream(pieces) {
  let held = '';
  for await (const piece of pieces) {
    if (!backMap.size) { yield piece; continue; }
    held += piece;
    // Keep back a tail that could still grow into a stand-in: "P", "Pers", "Person", "Person A".
    const m = held.match(/(?:\b(?:P(?:e(?:r(?:s(?:o(?:n)?)?)?)?)?|T(?:o(?:w(?:n)?)?)?)|\b(?:Person|Town) [A-Z]{0,2})$/i);
    const cut = m ? held.length - m[0].length : held.length;
    const ready = held.slice(0, cut);
    held = held.slice(cut);
    if (ready) yield unmaskNames(ready);
  }
  if (held) yield unmaskNames(held);
}

/** What was swapped lately, newest first (owner only: these are his real names). */
export function recentSwaps(limit = 100) {
  return swaps.slice(-limit).reverse();
}

/** Tests only. */
export function _resetMask() { list = null; standIns.clear(); backMap.clear(); counters.person = 0; counters.town = 0; swaps.length = 0; }

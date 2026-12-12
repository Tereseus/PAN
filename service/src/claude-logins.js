// The Claude sign-ins on this computer, which one ΠAN uses, and moving on when one is used up (board 1403).
//
// The owner, Dec 12: switching ΠAN between his Claude accounts should be as quick as picking a
// model. Until then the login folder was picked by code alone (a folder made only for ΠAN first,
// else the newest `.claude`), and switching meant renaming a folder on the hub by hand; when the
// one in use hit its weekly limit, ΠAN had no smart model at all while his other account had room.
//
// Now: every sign-in found is listed (C:\Users\<name>\.claude and any .claude-<something> beside it
// with a .credentials.json), in the owner's order (setting claude_logins_order, set by one tap on
// his phone, never by voice: voice ID let a video through). ΠAN uses the first one that is not at
// its limit. A login that hits its limit is marked until then (setting claude_logins_limits) and
// the next one takes over by itself; when the time passes, the first one is used again.
// Only the masked email (tz…@gmail.com) and the plan name ever leave this file; no token, no key.

import { readdirSync, statSync, readFileSync } from 'node:fs';
import { get, run } from './db.js';

const ORDER_KEY = 'claude_logins_order';
const LIMITS_KEY = 'claude_logins_limits';

function readSetting(key) {
  try { return JSON.parse(String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value || 'null')); } catch { return null; }
}
function writeSetting(key, value) {
  try { run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (:k, :v, datetime('now','localtime'))", { ':k': key, ':v': JSON.stringify(value) }); } catch {}
}

/** The owner's order and the limits, from settings. */
export function loginPrefs() {
  const order = readSetting(ORDER_KEY);
  const limits = readSetting(LIMITS_KEY);
  return { order: Array.isArray(order) ? order.map(String) : [], limits: limits && typeof limits === 'object' ? limits : {} };
}

/**
 * Every Claude sign-in under C:\Users, with when its credentials were last renewed.
 * The built-in order: a folder made only for ΠAN (.claude-pan) first, then the rest newest first.
 */
export function findLogins(env = process.env, fsx = { readdirSync, statSync }) {
  const root = `${env.SystemDrive || 'C:'}\\Users`;
  let names = [];
  try { names = fsx.readdirSync(root); } catch { return []; }
  const out = [];
  const seen = new Set();
  for (const name of names) {
    let inside = [];
    try { inside = fsx.readdirSync(`${root}\\${name}`); } catch {}
    const folders = ['.claude-pan', '.claude', ...inside.filter((f) => /^\.claude[-.]/.test(f) && f !== '.claude-pan')];
    for (const f of folders) {
      const dir = `${root}\\${name}\\${f}`;
      if (seen.has(dir.toLowerCase())) continue;
      try {
        const at = fsx.statSync(`${dir}\\.credentials.json`).mtimeMs;
        seen.add(dir.toLowerCase());
        out.push({ dir, at, own: f === '.claude-pan' });
      } catch {}
    }
  }
  return out.sort((a, b) => (b.own - a.own) || (b.at - a.at));
}

/** The logins in the owner's order: those he placed first, then the rest in the built-in order. */
export function orderLogins(logins, order = []) {
  const rank = (l) => { const i = order.findIndex((d) => d.toLowerCase() === l.dir.toLowerCase()); return i < 0 ? Infinity : i; };
  return logins.map((l, i) => ({ l, i })).sort((a, b) => (rank(a.l) - rank(b.l)) || (a.i - b.i)).map((x) => x.l);
}

function limitOf(limits, dir) {
  const k = Object.keys(limits || {}).find((d) => d.toLowerCase() === String(dir).toLowerCase());
  return k ? Number(limits[k]) || 0 : 0;
}

/** The login to use now: the first in order not at its limit; all at their limit = the first (it says why). */
export function pickLogin(logins, { order = [], limits = {} } = {}, now = Date.now()) {
  const list = orderLogins(logins, order);
  return list.find((l) => !(limitOf(limits, l.dir) > now)) || list[0] || null;
}

/** Whether this login is at its limit now. */
export function loginLimited(dir, now = Date.now(), prefs = loginPrefs()) {
  return !!dir && limitOf(prefs.limits, dir) > now;
}

/** Mark a login used up until `until` (ms). Old marks are dropped. */
export function markLimited(dir, until, now = Date.now()) {
  if (!dir) return;
  const limits = Object.fromEntries(Object.entries(loginPrefs().limits).filter(([d, t]) => Number(t) > now && d.toLowerCase() !== dir.toLowerCase()));
  if (until > now) limits[dir] = until;
  writeSetting(LIMITS_KEY, limits);
  kept = null;
}

/** A good answer from this login: it is not at its limit. */
export function clearLimited(dir) {
  const p = loginPrefs();
  if (!limitOf(p.limits, dir)) return;
  markLimited(dir, 0);
}

/** One tap on the phone: this login first, the others keep their order behind it. */
export function useFirst(dir, env = process.env, fsx = { readdirSync, statSync }) {
  const logins = findLogins(env, fsx);
  const hit = logins.find((l) => l.dir.toLowerCase() === String(dir).toLowerCase());
  if (!hit) return false;
  const rest = orderLogins(logins, loginPrefs().order).filter((l) => l !== hit).map((l) => l.dir);
  writeSetting(ORDER_KEY, [hit.dir, ...rest]);
  kept = null;
  return true;
}

function maskEmail(e) {
  const m = /^([^@]{0,2})[^@]*(@.+)$/.exec(String(e || ''));
  return m ? `${m[1]}…${m[2]}` : '';
}

/** The account a login folder belongs to, masked, and its plan. Claude keeps it in .claude.json. */
export function accountOf(dir, read = (p) => readFileSync(p, 'utf8')) {
  const home = dir.replace(/\\[^\\]+$/, '');
  const files = [`${dir}\\.claude.json`, ...(/\\\.claude$/i.test(dir) ? [`${home}\\.claude.json`] : [])];
  for (const f of files) {
    try {
      const a = JSON.parse(read(f))?.oauthAccount;
      if (a?.emailAddress) return { email: maskEmail(a.emailAddress), plan: String(a.planDisplayName || '') };
    } catch {}
  }
  return { email: '', plan: '' };
}

/** For the phone's list: each sign-in in order, which is in use, and which are at their limit until when. */
export function loginList(now = Date.now(), env = process.env, fsx = { readdirSync, statSync }) {
  const prefs = loginPrefs();
  const logins = orderLogins(findLogins(env, fsx), prefs.order);
  const using = pickLogin(logins, prefs, now);
  return logins.map((l) => {
    const until = limitOf(prefs.limits, l.dir);
    return { id: l.dir, ...accountOf(l.dir), inUse: l === using, limitedUntil: until > now ? until : null };
  });
}

let kept = null;   // { at, dir }: read every call otherwise (each Claude program start, each turn's check)
/** The folder ΠAN's Claude calls use now (smart-model.js claudeConfigDir). Kept 10 s. */
export function currentLogin(env = process.env, fsx = { readdirSync, statSync }, now = Date.now(), prefs = null) {
  if (!prefs && kept && now - kept.at < 10_000) return kept.dir;
  const p = prefs || loginPrefs();
  const dir = pickLogin(findLogins(env, fsx), p, now)?.dir || null;
  if (!prefs) kept = { at: now, dir };
  return dir;
}

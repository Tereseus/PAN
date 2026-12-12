// The money lock on the hub (board 1389, the owner Dec 11 2026: "Like Charles Schwab or Chase, they should
// never be able to be accessed ... we can just entirely block them through PAN"). ΠAN never opens a bank,
// broker, payment or crypto website on his computers, and never runs a command that reaches one. The same
// list as the phone (MoneyLock.kt) and the browser extension: money-lock.json, built by
// tools/build-money-lock.py from Wikidata and a hand list. A site counts with every part of it
// (secure.chase.com is chase.com). Apps on the phone are judged on the phone itself. No setting turns it off.
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const HERE = dirname(fileURLToPath(import.meta.url));
let SITES = null;
function sites() {
  if (!SITES) {
    try { SITES = new Set(JSON.parse(readFileSync(join(HERE, 'money-lock.json'), 'utf8')).websites || []); }
    catch { SITES = new Set(); }
  }
  return SITES;
}

/** Pure: the site in an address or a bare host ("https://www.chase.com/x" gives chase.com), or null. */
export function hostOf(s) {
  const t = String(s || '').trim().toLowerCase();
  if (!t || /\s/.test(t)) return null;
  try {
    const h = new URL(t.includes('://') ? t : `https://${t}`).hostname.replace(/^www\./, '').replace(/\.$/, '');
    return h.includes('.') && /^[a-z0-9.-]+$/.test(h) ? h : null;
  } catch { return null; }
}

/** Pure: is this host on the list, itself or as part of a listed site? */
export function siteLocked(host, set = sites()) {
  let h = hostOf(host);
  while (h && h.includes('.')) {
    if (set.has(h)) return true;
    h = h.slice(h.indexOf('.') + 1);
  }
  return false;
}

/** Pure: every web address in a piece of text (a command, a target): links and bare names like chase.com. */
export function hostsIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s"'`<>|]*)?/gi)) {
    const h = hostOf(m[0]);
    if (h) out.add(h);
  }
  return [...out];
}

/** The money site a text reaches, or '' when none. */
export function moneySiteIn(text, set = sites()) {
  return hostsIn(text).find((h) => siteLocked(h, set)) || '';
}

/** The plain words ΠAN says when the lock holds. */
export function lockedWords(host) {
  return `${host} is a money website, and ΠAN never uses those. You do that one yourself.`;
}

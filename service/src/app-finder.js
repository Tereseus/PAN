// App and device finder (board 1279, the owner's pick Dec 11: phone list first, outside connectors
// only from a list we check). ΠAN reads which apps open on the owner's phone (ΠAN's own shell, the
// 'apps' read), matches each to a way it can drive the thing behind it, and says which are already
// connected. Today's ways: a Home Assistant integration (most home devices; the ones marked local
// need no account), ΠAN's own phone tools, or screen control. Money apps never appear (money-lock.js).
//
// KNOWN is a table of app IDs (package names), checked by hand: data, not a word list. An app missing
// from it is simply not listed; a new entry is a line here. Home Assistant's own discovery (the setups
// it found on the network by itself) is the other source: those are offered with the owner's yes.
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// kind: 'home' = a Home Assistant integration (ha: its domain; local: works on the home network with
// no account; account: needs the maker's sign in once inside Home Assistant). 'pan' = ΠAN drives it
// itself. 'screen' = only through screen control.
export const KNOWN = {
  'com.tplink.iot': { name: 'Tapo', what: 'plugs, lights and cameras', kind: 'home', ha: 'tplink', local: true, account: true },
  'com.wizconnected.wiz2': { name: 'WiZ', what: 'lights', kind: 'home', ha: 'wiz', local: true },
  'com.gree.ewpesmart': { name: 'Gree+', what: 'air conditioners', kind: 'home', ha: 'gree', local: true },
  'com.midea.ai.overseas': { name: 'Midea', what: 'air conditioners', kind: 'screen', note: 'Home Assistant has no Midea integration of its own; an outside add-on is not set up by ΠAN' },
  'com.roborock.smart': { name: 'Roborock', what: 'the robot vacuum', kind: 'home', ha: 'roborock', account: true },
  'com.xiaomi.smarthome': { name: 'Mi Home', what: 'Xiaomi devices', kind: 'home', ha: 'xiaomi_miio', local: true, account: true },
  'com.google.android.apps.chromecast.app': { name: 'Google Home', what: 'speakers and screens that cast', kind: 'home', ha: 'cast', local: true },
  'com.epson.iprojection': { name: 'Epson iProjection', what: 'the projector', kind: 'home', ha: 'epson', local: true },
  'com.starlink.mobile': { name: 'Starlink', what: 'the dish and router', kind: 'home', ha: 'starlink', local: true },
  'xyz.goodcloud.glinet': { name: 'GL.iNet', what: 'the travel router', kind: 'home', ha: 'glinet', local: true },
  'com.glinet.kvm': { name: 'GL.iNet KVM', what: 'the remote KVM', kind: 'screen' },
  'com.brother.mfc.mobileconnect': { name: 'Brother', what: 'the printer', kind: 'home', ha: 'brother', local: true },
  'com.hp.printercontrol': { name: 'HP Smart', what: 'the printer', kind: 'home', ha: 'ipp', local: true },
  'jp.co.canon.bsd.ad.pixmaprint': { name: 'Canon PRINT', what: 'the printer', kind: 'home', ha: 'ipp', local: true },
  'com.hualai': { name: 'Wyze', what: 'cameras and plugs', kind: 'screen', note: 'no Home Assistant integration of its own' },
  'com.coolkit': { name: 'eWeLink', what: 'Sonoff switches', kind: 'screen', note: 'only through an add-on from outside Home Assistant (not set up by ΠAN)' },
  'com.ninebot.segway': { name: 'Segway', what: 'the scooter', kind: 'screen' },
  'com.oceanwing.soundcore': { name: 'Soundcore', what: 'earbuds and speakers', kind: 'screen' },
  'com.vivosun.android': { name: 'VIVOSUN', what: 'grow tent controller', kind: 'screen' },
  'com.spotify.music': { name: 'Spotify', what: 'music', kind: 'pan', how: 'ΠAN plays music on it by voice' },
  'com.google.android.apps.youtube.music': { name: 'YouTube Music', what: 'music', kind: 'pan', how: 'ΠAN plays music on it by voice' },
  'com.google.android.apps.maps': { name: 'Google Maps', what: 'directions', kind: 'pan', how: 'ΠAN starts directions by voice' },
  'com.whatsapp': { name: 'WhatsApp', what: 'messages', kind: 'pan', how: 'ΠAN reads new messages when Messages is on' },
  'com.viber.voip': { name: 'Viber', what: 'messages', kind: 'pan', how: 'ΠAN reads new messages when Messages is on' },
  'com.facebook.orca': { name: 'Messenger', what: 'messages', kind: 'pan', how: 'ΠAN reads new messages when Messages is on' },
  'org.telegram.messenger': { name: 'Telegram', what: 'messages', kind: 'pan', how: 'ΠAN reads new messages when Messages is on' },
  'org.thoughtcrime.securesms': { name: 'Signal', what: 'messages', kind: 'pan', how: 'ΠAN reads new messages when Messages is on' },
  'com.google.android.apps.messaging': { name: 'Messages', what: 'texts', kind: 'pan', how: 'ΠAN reads new texts when Messages is on' },
  'com.google.android.calendar': { name: 'Calendar', what: 'your calendar', kind: 'pan', how: 'ΠAN reads your events' },
  'io.heckel.ntfy': { name: 'ntfy', what: 'notifications', kind: 'pan', how: 'ΠAN can send you notifications through it' },
};

const HERE = dirname(fileURLToPath(import.meta.url));
let _money = null;
function moneyApps() {
  if (!_money) {
    try { _money = new Set(JSON.parse(readFileSync(join(HERE, 'money-lock.json'), 'utf8')).packages || []); }
    catch { _money = new Set(); }
  }
  return _money;
}

/** Pure: the package names in `cmd package query-activities --brief` output (one "pkg/activity" a line). */
export function packagesIn(out) {
  const s = new Set();
  for (const w of String(out || '').split(/\s+/)) {
    const m = /^([A-Za-z][\w]*(?:\.[\w]+)+)\/[\w.$]+$/.exec(w);
    if (m) s.add(m[1]);
  }
  return [...s].sort();
}

/**
 * Pure: what was found and how ΠAN can drive it. haDomains: the integrations Home Assistant already
 * has (connected); found: HA's own discovered setups by domain (offered with a yes).
 */
export function match(pkgs, { haDomains = new Set(), found = new Set(), haOn = false, money = moneyApps() } = {}) {
  const out = [];
  for (const p of pkgs) {
    const k = KNOWN[p];
    if (!k || money.has(p)) continue;
    const item = { pkg: p, name: k.name, what: k.what, kind: k.kind };
    if (k.kind === 'home') {
      item.ha = k.ha;
      if (haDomains.has(k.ha)) { item.state = 'connected'; item.how = `ΠAN drives ${k.what} through Home Assistant`; }
      else if (!haOn) { item.state = 'needs_ha'; item.how = 'Connect Home Assistant first (Your home card)'; }
      else if (found.has(k.ha)) { item.state = 'found'; item.how = `Home Assistant found ${k.what} on your network: ΠAN can add it with your yes`; }
      else if (k.account) { item.state = 'sign_in'; item.how = `Add ${k.name} inside Home Assistant once, with your ${k.name} sign in`; }
      else { item.state = 'add'; item.how = `Home Assistant can drive ${k.what} on your home network with no account (adding it is the next step)`; }
      if (k.note) item.note = k.note;
    } else if (k.kind === 'pan') { item.state = 'ready'; item.how = k.how; }
    else { item.state = 'screen'; item.how = `Only by using the app on your screen (screen control)${k.note ? `: ${k.note}` : ''}`; }
    out.push(item);
  }
  const order = { connected: 0, ready: 1, found: 2, add: 3, sign_in: 4, needs_ha: 5, screen: 6 };
  return out.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
}

/** Pure: one short spoken line about what was found. */
export function sayFound(items) {
  const n = (s) => items.filter((i) => i.state === s).length;
  const names = (s) => items.filter((i) => i.state === s).map((i) => i.name);
  const parts = [];
  if (n('connected')) parts.push(`I already drive ${names('connected').join(', ')}`);
  if (n('found')) parts.push(`I can add ${names('found').join(', ')} with your yes`);
  if (n('add')) parts.push(`${names('add').join(', ')} can join Home Assistant with no account`);
  if (n('sign_in')) parts.push(`${names('sign_in').join(', ')} ${n('sign_in') > 1 ? 'need' : 'needs'} your sign in once inside Home Assistant`);
  if (!parts.length) return 'I found nothing new I can drive.';
  return parts.join('. ') + '.';
}

let _last = null;

/**
 * Read the owner's phone and Home Assistant now. shell: (action, args) => the shell route's answer
 * (routes/api.js); ha: home-assistant.js. Kept in memory for the page and the voice tool.
 */
export async function scan({ shell, ha, device = '' } = {}) {
  const r = await shell('apps', {}, device);
  if (!r?.ok) throw new Error(r?.error || 'the phone did not answer');
  const res = r.result || {};
  const pkgs = packagesIn(res.out ?? res.stdout ?? res.output ?? '');
  if (!pkgs.length) throw new Error('the phone gave no app list');
  let haDomains = new Set(), found = new Set(), haOn = false;
  try {
    haOn = !!ha?.haStatus?.().configured;
    if (haOn) {
      const entries = await ha.haApi('/config/config_entries/entry');
      haDomains = new Set((entries || []).filter((e) => e.state !== 'not_loaded').map((e) => e.domain));
      const flows = await ha.haApi('/config/config_entries/flow');
      found = new Set((flows || []).map((f) => f.handler));
    }
  } catch (e) { console.warn('[finder] Home Assistant:', e.message); }
  const items = match(pkgs, { haDomains, found, haOn });
  _last = { at: new Date().toISOString(), apps: pkgs.length, items, say: sayFound(items) };
  return _last;
}

export const lastScan = () => _last;

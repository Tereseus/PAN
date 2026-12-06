// Where he is and what the daylight is doing there: part of the live world (INTUITION-STATE.md
// v2, "Place" and "Time and light"), kept in memory and read on every voice turn.
//
// Why this exists (2026-11-10): asked "what time does the sun come up where I am" eight times,
// PAN answered "your GPS is off" every time, including on turns where the phone had sent its
// place. The voice model never saw the place, and nothing in PAN knew the daylight. A person
// in the room just knows it is dark and roughly when the sun comes up; so does the world now.
//
// - The phone's last GPS fix is kept here (memory first, the settings row `last_phone_place`
//   so a restart keeps it). A turn without GPS still knows the last place, with its age.
// - Sunrise and sunset are computed from that place and the date with the NOAA formula: no
//   network, no lookup, microseconds. Accurate to about a minute, which is what a person needs.
// Coordinates stay on the hub: the voice line carries the place name, never the numbers.

import { get, run } from '../db.js';

const KEY = 'last_phone_place';
const SAVE_EVERY_MS = 5 * 60_000;
let _last = null;          // { lat, lng, address, at }
let _loaded = false;
let _savedAt = 0;

function load() {
  if (_loaded) return;
  _loaded = true;
  try {
    const raw = get(`SELECT value FROM settings WHERE key = '${KEY}'`)?.value;
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v.lat === 'number' && typeof v.lng === 'number') _last = v;
  } catch {}
}

/** Called with the phone's sensors on every turn that carries them. */
export function notePhoneGps(gps) {
  if (!gps || typeof gps.lat !== 'number' || typeof gps.lng !== 'number') return;
  if (!Number.isFinite(gps.lat) || !Number.isFinite(gps.lng)) return;
  load();
  const moved = !_last || Math.abs(_last.lat - gps.lat) > 0.002 || Math.abs(_last.lng - gps.lng) > 0.002;
  // The fix's own age when the phone sends it (app 0.5.86+, age_s): an old fix is not news.
  const at = Number.isFinite(gps.age_s) && gps.age_s > 0 ? Date.now() - gps.age_s * 1000 : Date.now();
  if (_last && !moved && at < (_last.at || 0)) return;
  _last = { lat: gps.lat, lng: gps.lng, address: gps.address || (moved ? null : _last?.address) || null, at, ...(gps.via ? { via: gps.via } : {}) };
  if (moved || Date.now() - _savedAt > SAVE_EVERY_MS) {
    _savedAt = Date.now();
    try { run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { ':k': KEY, ':v': JSON.stringify(_last) }); } catch {}
  }
}

// --- Wi-Fi places (board 1058, Dec 2) ----------------------------------------------------------
// Indoors the phone has no fresh fix, so "where he is" went stale ("his phone's last place, 3 h
// ago") while he sat at home. The phone now sends a short hash of the Wi-Fi network it is on
// (never its name). A network's place is learned from turns with a fresh, close fix; it is used
// once two fixes agree, and never for a network seen in two places far apart (a phone's or car's
// hotspot travels with him).
const WIFI_KEY = 'wifi_places';
const WIFI_FRESH_S = 120;       // a fix this fresh teaches the network's place
const WIFI_ACCURACY_M = 100;    // and this close
const WIFI_SAME_DEG = 0.01;     // about 1 km: the same place
const WIFI_MAX = 60;
let _wifi = null;
function wifiMap() {
  if (_wifi) return _wifi;
  try { const raw = get(`SELECT value FROM settings WHERE key = '${WIFI_KEY}'`)?.value; _wifi = raw ? JSON.parse(raw) : {}; } catch { _wifi = {}; }
  if (!_wifi || typeof _wifi !== 'object') _wifi = {};
  return _wifi;
}
function saveWifi() {
  const ids = Object.keys(_wifi);
  if (ids.length > WIFI_MAX) ids.sort((a, b) => (_wifi[a].at || 0) - (_wifi[b].at || 0)).slice(0, ids.length - WIFI_MAX).forEach((k) => delete _wifi[k]);
  try { run('INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)', { ':k': WIFI_KEY, ':v': JSON.stringify(_wifi) }); } catch {}
}
/** Pure: a network's record after a fresh fix there. */
export function learnWifiPlace(rec, gps, now = Date.now()) {
  if (!rec) return { lat: gps.lat, lng: gps.lng, address: gps.address || null, n: 1, at: now };
  const same = Math.abs(rec.lat - gps.lat) <= WIFI_SAME_DEG && Math.abs(rec.lng - gps.lng) <= WIFI_SAME_DEG;
  if (!same) return { ...rec, moves: true, at: now };
  return { ...rec, address: gps.address || rec.address, n: (rec.n || 1) + 1, at: now };
}
/** Pure: the place a network stands for, or null (not learned twice, or it travels). */
export function wifiPlaceOf(rec) {
  return rec && !rec.moves && (rec.n || 0) >= 2 && rec.address ? { lat: rec.lat, lng: rec.lng, address: rec.address } : null;
}
/**
 * Called with the phone's sensors on every turn that carries them: the GPS fix as before, and the
 * Wi-Fi network learned (a fresh fix) or used (no fresh fix, a known network).
 */
export function notePhonePlace(phone) {
  const gps = phone?.gps;
  const wifi = typeof phone?.wifi?.id === 'string' ? phone.wifi.id.slice(0, 32) : null;
  const hasFix = gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lng);
  const fresh = hasFix && (!Number.isFinite(gps.age_s) || gps.age_s <= WIFI_FRESH_S);
  if (hasFix) notePhoneGps(gps);
  if (!wifi) return;
  const map = wifiMap();
  const moving = hasFix && Number(gps.speed) > 3;
  if (fresh && !moving && Number.isFinite(gps.accuracy) && gps.accuracy <= WIFI_ACCURACY_M && Number.isFinite(gps.age_s)) {
    map[wifi] = learnWifiPlace(map[wifi], gps);
    saveWifi();
    return;
  }
  if (fresh) return;
  const w = wifiPlaceOf(map[wifi]);
  if (w) notePhoneGps({ ...w, via: 'wifi' });
}

// --- Home, by name (board 1259, Dec 5) ---------------------------------------------------------
// Intuition's "where" showed the phone's street address on his screen. The owner: show something
// like "home" instead. Home is learned, never typed in: the Wi-Fi place his phone has been fixed
// at most often (a place that travels never counts). Near it, the place is "home"; elsewhere it is
// how far from home, so no street is ever shown.
const HOME_MIN_N = 3;          // fixes needed before a Wi-Fi place can be home
const HOME_NEAR_KM = 0.3;      // this close counts as home (one building, a weak indoor fix)

/** Pure: the learned Wi-Fi place seen most often, or null. */
export function homeOf(map) {
  let best = null;
  for (const rec of Object.values(map || {})) {
    if (!wifiPlaceOf(rec) || (rec.n || 0) < HOME_MIN_N) continue;
    if (!best || rec.n > best.n) best = rec;
  }
  return best ? { lat: best.lat, lng: best.lng, n: best.n } : null;
}
export function homePlace() { return homeOf(wifiMap()); }

export function kmBetween(a, b) {
  const R = 6371, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Pure: "home", "away, 3 km from home", or null when there is no place or no home yet. */
export function placeName(p, home) {
  if (!p || !home || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  const km = kmBetween(p, home);
  if (km <= HOME_NEAR_KM) return 'home';
  return `away, ${km < 10 ? km.toFixed(1) : Math.round(km)} km from home`;
}

/** The last known place, or null when there is none or it is older than maxAgeMs. */
export function lastPlace(maxAgeMs = 12 * 60 * 60_000) {
  load();
  if (!_last) return null;
  const age = Date.now() - (_last.at || 0);
  return age <= maxAgeMs ? { ..._last, age_ms: age } : null;
}

// --- sun ------------------------------------------------------------------------------------
// NOAA solar calculator (the "General Solar Position" equations), zenith 90.833 deg for
// sunrise/sunset. Returns UTC milliseconds, or null in polar day/night.
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function sunTimes(lat, lng, when = new Date()) {
  const dayStartUtc = Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate());
  const doy = Math.floor((dayStartUtc - Date.UTC(when.getUTCFullYear(), 0, 1)) / 86400000) + 1;
  const g = (2 * Math.PI / 365) * (doy - 1 + 0.5);
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
    - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosHa = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(decl)) - Math.tan(rad(lat)) * Math.tan(decl);
  if (cosHa > 1 || cosHa < -1) return null;
  const ha = deg(Math.acos(cosHa));
  const riseMin = 720 - 4 * (lng + ha) - eqTime;
  const setMin = 720 - 4 * (lng - ha) - eqTime;
  return { sunrise: dayStartUtc + riseMin * 60000, sunset: dayStartUtc + setMin * 60000 };
}

function hm(ms, tz) {
  try { return new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }); }
  catch { return new Date(ms).toISOString().slice(11, 16); }
}

/** "dark; sun up at 07:06, down at 17:13" for the last known place, in his zone, or ''. */
export function daylightLine(tz, now = Date.now()) {
  const p = lastPlace();
  if (!p) return '';
  // The place's own zone when the weather for it is known (Dec 2: the car unit's clock is not on the
  // place's time, and abroad the line said "sunrise today was 00:30"). Else his zone as before.
  tz = placeZone(p) || tz;
  const today = sunTimes(p.lat, p.lng, new Date(now));
  if (!today) return '';
  const tomorrow = sunTimes(p.lat, p.lng, new Date(now + 86400000));
  // Both times, always: with only the next event, a daylight line carried the sunset alone
  // and the model, asked for sunrise, read the clock instead (hub bench, 2026-11-11).
  const rise = hm(today.sunrise, tz), set = hm(today.sunset, tz);
  if (now < today.sunrise) return `dark now (sunrise today ${rise}, sunset ${set})`;
  if (now < today.sunset) return `daylight now (sunrise today was ${rise}, sunset ${set})`;
  return `dark now (sunset today was ${set}${tomorrow ? `, sunrise tomorrow ${hm(tomorrow.sunrise, tz)}` : ''})`;
}

// --- weather, kept in the background -----------------------------------------------------------
// A person in the room knows if it is raining. Fetched for the last known place at most every
// 30 minutes, started by a read but never awaited by it: a voice turn uses what is already there.
const WX_EVERY_MS = 30 * 60_000;
const WX_CODES = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'fog',
  51: 'drizzle', 53: 'drizzle', 55: 'drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 80: 'showers', 81: 'showers', 82: 'heavy showers',
  95: 'thunderstorms', 96: 'thunderstorms', 99: 'thunderstorms',
};
let _wx = null;            // { text, at, lat, lng, tz }
let _wxBusy = false;

async function refreshWeather(p) {
  _wxBusy = true;
  try {
    const url = 'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${p.lat.toFixed(3)}&longitude=${p.lng.toFixed(3)}` +
      '&current=temperature_2m,weather_code,wind_speed_10m' +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1';
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const j = await res.json();
    const c = j.current || {}, d = j.daily || {};
    const bits = [];
    if (c.temperature_2m != null) bits.push(`${Math.round(c.temperature_2m)}C ${WX_CODES[c.weather_code] || ''}`.trim());
    if (d.temperature_2m_min?.[0] != null) bits.push(`today ${Math.round(d.temperature_2m_min[0])} to ${Math.round(d.temperature_2m_max[0])}C`);
    if (d.precipitation_probability_max?.[0] != null) bits.push(`${d.precipitation_probability_max[0]}% chance of rain`);
    // timezone=auto: the place's own zone comes back with the weather (used for its sunrise below).
    if (bits.length) _wx = { text: bits.join(', '), at: Date.now(), lat: p.lat, lng: p.lng, tz: typeof j.timezone === 'string' ? j.timezone : null };
  } catch {} finally { _wxBusy = false; }
}

/** The time zone of the place (from the weather service, timezone=auto), or null. */
export function placeZone(p = lastPlace()) {
  if (!p || !_wx?.tz) return null;
  return Math.abs(_wx.lat - p.lat) < 0.5 && Math.abs(_wx.lng - p.lng) < 0.5 ? _wx.tz : null;
}

/** "weather 14C clear, today 9 to 17C, 0% chance of rain", or '' (then starts a fetch). */
export function weatherLine() {
  const p = lastPlace();
  if (!p) return '';
  const near = _wx && Math.abs(_wx.lat - p.lat) < 0.2 && Math.abs(_wx.lng - p.lng) < 0.2;
  if ((!near || Date.now() - _wx.at > WX_EVERY_MS) && !_wxBusy) refreshWeather(p);
  return near && Date.now() - _wx.at < 3 * WX_EVERY_MS ? `weather ${_wx.text}` : '';
}

/** The place part of the situation line: this turn's place, else the last known one with its age. */
// The situation line's label (Dec 2, location bench, 52 made-up questions per model in English, slang,
// Greek and Japanese): "background only, never read it out" read as "do not use it", and the voice
// model said "your GPS is off" with the place right there. This label and the place on its own line
// (placeOwnLine): voice model 35% to 58% right (63% with an older fix), the hub model 75% to 83%, no
// place dragged into other answers, no time cost.
export const SITUATION_LABEL = 'Situation (true right now; use it whenever his question depends on it, never recite it unprompted)';
export const SITUATION_LABEL_OLD = 'Situation (background only, never read it out)';

/** "Where he is now: <address>." on its own line, with the fix's age when it is old, or ''. */
// A turn's own fix older than this is not "now" (app 0.5.86+ sends its age): the last place
// decides, which a known Wi-Fi network may have refreshed (notePhonePlace).
const TURN_FIX_STALE_S = 600;
const turnFix = (g) => (g?.address && !(Number.isFinite(g.age_s) && g.age_s > TURN_FIX_STALE_S) ? g : null);

// The words stay while he is near the fix they were made from (Dec 6 drive, board 1272). This line
// is the first thing the reader reads, so any change to it makes the reader read its whole prompt
// again. In the car it changed on 5 of 10 turns (the next street, or the same area spelt Chalkidiki,
// Halkidiki or in Greek by different lookups): 700 to 900 tokens at about 220 a second, 3.4 to 3.8 s
// before the first word, against 0.3 s with the prompt kept. Driving, a street is stale in seconds
// anyway: the line holds within 5 km; standing still, within 300 m. Fresh words at least every 10 min.
const STEADY_MOVING_KM = 5;
const STEADY_STILL_KM = 0.3;
const STEADY_MS = 10 * 60_000;
let _saidPlace = null;   // { line, lat, lng, at }: the last fresh line and the fix it came from
export function _resetSaidPlace() { _saidPlace = null; }
function steadyLine(line, fix, now = Date.now()) {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return line;
  const km = Number(fix.speed) > 3 ? STEADY_MOVING_KM : STEADY_STILL_KM;
  if (_saidPlace && now - _saidPlace.at <= STEADY_MS && kmBetween(_saidPlace, fix) <= km) return _saidPlace.line;
  _saidPlace = { line, lat: fix.lat, lng: fix.lng, at: now };
  return line;
}

export function placeOwnLine(turnGps, now = Date.now()) {
  turnGps = turnFix(turnGps);
  if (turnGps?.address) return steadyLine(`Where he is now: ${String(turnGps.address).slice(0, 60)}.`, turnGps, now);
  const p = lastPlace();
  if (!p?.address) return '';
  const mins = Math.round(p.age_ms / 60000);
  if (mins < 5) return steadyLine(`Where he is now: ${String(p.address).slice(0, 60)}.`, p, now);
  const ago = mins < 90 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return `Where he is now: ${String(p.address).slice(0, 60)} (his phone's last place, ${ago}).`;
}

export function placeLine(turnGps) {
  turnGps = turnFix(turnGps);
  if (turnGps?.address) return `his phone is at ${String(turnGps.address).slice(0, 60)}`;
  const p = lastPlace();
  if (!p?.address) return '';
  const mins = Math.round(p.age_ms / 60000);
  // A fix this fresh reads the same as one sent with the turn, so the read ahead matches the turn.
  if (mins < 5) return `his phone is at ${String(p.address).slice(0, 60)}`;
  const ago = mins < 5 ? 'just now' : mins < 90 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return `his phone was at ${String(p.address).slice(0, 60)} (${ago}; no fix with this turn)`;
}

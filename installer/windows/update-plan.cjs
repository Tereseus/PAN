// What PAN's launcher decides about updating itself (LAUNCH-READINESS step 3, board 1399). Pure
// functions only; pan-update.cjs does the downloading, unpacking and switching.
//
// A release is release.json beside its zip (the same files PAN Setup reads), plus release.json.sig:
// an Ed25519 signature over the exact bytes of release.json, made with the release key that only the
// owner's build computer holds (sign-release.cjs). Every install keeps the public half in install.json
// (release_key), written by Setup from the kit it was installed from. A release that is not signed by
// that key is never used, wherever it came from.

const crypto = require('crypto');

/** True when sig (base64) is the release key's signature over bytes (Buffer or string). */
function signedByUs(bytes, sigB64, publicKeyPem) {
  if (!publicKeyPem || !sigB64) return false;
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes)), key, Buffer.from(String(sigB64).trim(), 'base64'));
  } catch { return false; }
}

// Versions are "<yyyy.mm.dd>.<hhmm>-<commit>" (build-bundle.py, the commit's UTC time); kits built
// before Dec 12 2026 have no time: "2026.12.09-eb638647". Older is smaller.
const VERSION = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d{1,4}))?-([0-9a-f]{7,40})$/;

function versionKey(v) {
  const m = VERSION.exec(String(v || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0)] : null;
}

/** True when a is newer than b. Unreadable versions are never newer. */
function newer(a, b) {
  const x = versionKey(a), y = versionKey(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The hours an update may switch over, local time: [from, to). Default 03:00 to 05:00. */
function inQuietHours(now, hours = [3, 5]) {
  const h = new Date(now).getHours();
  const [from, to] = hours;
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

/**
 * Should this install take this release? Returns { take: true } or { take: false, why }.
 * release: the parsed release.json; signed: signedByUs() result; config: install.json.
 */
function decide({ release, signed, config, now = Date.now(), force = false }) {
  if (!signed) return { take: false, why: 'not signed by the release key' };
  if (!release || !release.version || !release.file || !/^[0-9a-f]{64}$/i.test(String(release.sha256 || ''))) return { take: false, why: 'release list not readable' };
  if (!/^[\w.-]+\.(zip|tar\.gz)$/.test(String(release.file)) || String(release.file).includes('..')) return { take: false, why: 'odd file name' };
  if (!versionKey(release.version)) return { take: false, why: 'odd version' };
  if (!newer(release.version, config.version)) return { take: false, why: 'nothing newer' };
  if ((config.bad_versions || []).includes(release.version)) return { take: false, why: `${release.version} failed here before` };
  if (config.updates === 'off') return { take: false, why: 'updates are off' };
  if (!force && !inQuietHours(now, config.update_hours)) return { take: false, why: 'waiting for the quiet hours' };
  return { take: true };
}

/** install.json after switching to version `to` for a trial. */
function trialConfig(config, to, now = Date.now()) {
  return { ...config, previous: config.version, version: to, trial: { version: to, at: new Date(now).toISOString() } };
}

/** install.json after a trial failed: back to the previous version, the new one marked bad. */
function rollbackConfig(config, why = '') {
  const bad = String(config.trial?.version || config.version);
  const back = config.previous && config.previous !== bad ? config.previous : config.version;
  const { trial, ...rest } = config;
  return { ...rest, version: back, bad_versions: [...new Set([...(config.bad_versions || []), bad])], last_update: { to: bad, ok: false, why, at: new Date().toISOString() } };
}

/** install.json after a trial passed. */
function passedConfig(config, now = Date.now()) {
  const { trial, ...rest } = config;
  return { ...rest, last_update: { to: config.version, ok: true, at: new Date(now).toISOString() } };
}

/** Old version folders to remove: everything but the current and the previous one. */
function oldVersions(dirs, config) {
  const keep = new Set([String(config.version), String(config.previous || '')]);
  return dirs.filter((d) => versionKey(d) && !keep.has(d));
}

module.exports = { signedByUs, newer, versionKey, inQuietHours, decide, trialConfig, rollbackConfig, passedConfig, oldVersions };

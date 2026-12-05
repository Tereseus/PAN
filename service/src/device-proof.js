// Device signing for the data dividend (board 1245, docs/SIGNING-PLAN.md layers 1 and 2, and step 4).
//
// The phone keeps a signing key in its security chip (StrongBox when it has one), made at pairing with
// the hub's one time challenge inside it, so its certificate chain proves the key is in a real,
// unmodified phone (attestation.js). Once a minute the phone signs a short manifest of what it sent
// the hub that minute: one line per item with the item's SHA-256, and the hash of its previous
// manifest, so the minutes form a chain and a dropped or reordered one shows.
//
// The manifest is plain text, signed as UTF-8 bytes and sent as the same text, so nothing has to be
// put in a canonical form on both sides:
//   pan-manifest-1
//   device <id>
//   minute <unix minute>
//   prev <sha256 hex of the previous manifest's text, or ->
//   item turn <sha256 hex>
//   ...
// A turn's item is SHA-256 of "turn\n<turn_key>\n<the words the phone sent>" (UTF-8): the turn key is
// the phone's own name for the turn (routes/api.js turn_key), the words are its `text`.
//
// An event counts as signed when the hash worked out again from the event itself (its turn key and
// the phone's words, kept in the event) is in a verified manifest from a key whose attestation
// passed. So an event edited later, one made up, or one from a device that cannot sign counts zero
// for the dividend; it still works for memory and everything else. The hub's own events and PCs'
// are never signed (the plan: they count zero for now).
//
// Tables (side tables; `events` is not changed): device_keys, device_manifests, manifest_items.

import crypto from 'crypto';
import { get, run, insert } from './db.js';
import { verifyChain, revokedSerials } from './attestation.js';

const sha256 = (s) => crypto.createHash('sha256').update(Buffer.from(String(s), 'utf8')).digest('hex');

/** Pure: the hash of one item, as the phone works it out. */
export function itemHash(kind, key, text) {
  return sha256(`${kind}\n${key}\n${text}`);
}
export const manifestHash = (body) => sha256(body);
/** The first 16 hex of SHA-256 over a public key's SubjectPublicKeyInfo DER (the phone's publicKey.encoded). */
export function spkiFingerprint(pem) {
  try { return crypto.createHash('sha256').update(crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16); }
  catch { return ''; }
}

export const LIMITS = { body: 64 * 1024, items: 2000, challengeMs: 10 * 60_000, futureMin: 5 };

/** Pure: a manifest's text as fields, or { error }. */
export function parseManifest(body) {
  const lines = String(body || '').split('\n');
  if (lines[0] !== 'pan-manifest-1') return { error: 'not a manifest' };
  const out = { device: '', minute: NaN, prev: '', items: [] };
  for (const l of lines.slice(1)) {
    if (!l) continue;
    const [k, a, b] = l.split(' ');
    if (k === 'device') out.device = l.slice(7);
    else if (k === 'minute') out.minute = Number(a);
    else if (k === 'prev') out.prev = a;
    else if (k === 'item' && a && /^[0-9a-f]{64}$/.test(b || '')) out.items.push({ kind: a, hash: b });
    else return { error: `a line it does not know: ${k}` };
  }
  if (!out.device || !Number.isInteger(out.minute) || !out.prev) return { error: 'device, minute or prev missing' };
  if (out.prev !== '-' && !/^[0-9a-f]{64}$/.test(out.prev)) return { error: 'bad prev' };
  if (out.items.length > LIMITS.items) return { error: 'too many items' };
  return out;
}

/**
 * Pure: checks one manifest against the device's key and the last manifest the hub has for that key.
 * Returns { ok, reason }. sig: base64 or base64url, DER ECDSA (what Android's SHA256withECDSA gives).
 */
export function checkManifest({ body, sig, device, publicKey, lastHash, now = Date.now() }) {
  const m = parseManifest(body);
  if (m.error) return { ok: false, reason: m.error, m: null };
  // The device line is the phone's own name for itself (a person's device is known to the hub by its
  // link key instead), so it is not compared: the key is this device's, which is what binds it.
  if (m.minute > Math.floor(now / 60_000) + LIMITS.futureMin) return { ok: false, reason: 'the manifest is from the future', m };
  let good = false;
  try { good = crypto.verify('sha256', Buffer.from(body, 'utf8'), publicKey, Buffer.from(String(sig).replace(/-/g, '+').replace(/_/g, '/'), 'base64')); }
  catch { good = false; }
  if (!good) return { ok: false, sigOk: false, reason: 'the signature does not match the device\'s key', m };
  const want = lastHash || '-';
  if (m.prev !== want) return { ok: false, sigOk: true, reason: lastHash ? 'the chain is broken: a manifest is missing or out of order' : 'the first manifest of a key must start the chain', m };
  return { ok: true, sigOk: true, reason: '', m };
}

// ---- Tables ----

let _ready = false;
export function ensureSchema(db = { run }) {
  if (_ready) return;
  db.run(`CREATE TABLE IF NOT EXISTS device_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, public_key TEXT NOT NULL, chain TEXT,
    attest_ok INTEGER NOT NULL DEFAULT 0, level TEXT, boot TEXT, locked INTEGER, reason TEXT,
    revocation_checked INTEGER, strongbox INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_device_keys_device ON device_keys(device, active)`);
  db.run(`CREATE TABLE IF NOT EXISTS device_manifests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, key_id INTEGER NOT NULL, minute INTEGER,
    body TEXT NOT NULL, sig TEXT NOT NULL, hash TEXT NOT NULL, prev TEXT, ok INTEGER NOT NULL, sig_ok INTEGER NOT NULL DEFAULT 0, reason TEXT,
    received_at INTEGER NOT NULL, UNIQUE(device, hash))`);
  db.run(`CREATE TABLE IF NOT EXISTS manifest_items (
    manifest_id INTEGER NOT NULL, kind TEXT NOT NULL, hash TEXT NOT NULL)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_manifest_items_hash ON manifest_items(hash)`);
  _ready = true;
}
export const _resetSchemaForTests = () => { _ready = false; };

// ---- Pairing: the challenge and the key ----

const challenges = new Map();   // device -> { value: Buffer, at }

/** A fresh one time challenge for this device (base64). */
export function newChallenge(device, now = Date.now()) {
  const value = crypto.randomBytes(32);
  challenges.set(String(device), { value, at: now });
  return value.toString('base64');
}

export const _setChallengeForTests = (device, value, at = Date.now()) => challenges.set(String(device), { value: Buffer.from(value), at });

/**
 * The phone's key and its chain. Checks the attestation against the challenge given to this device,
 * keeps the key (the old one of this device stops counting for new manifests) and returns the result.
 */
export function registerKey(device, { chain, strongbox = false } = {}, { db = { get, run, insert }, now = Date.now(), revoked, roots } = {}) {
  ensureSchema(db);
  const d = String(device || '');
  if (!d) return { ok: false, code: 400, error: 'no device' };
  const ch = challenges.get(d);
  challenges.delete(d);
  if (!ch || now - ch.at > LIMITS.challengeMs) return { ok: false, code: 409, error: 'ask for a challenge first (or it ran out)' };
  const r = verifyChain(chain, { challenge: ch.value, revoked: revoked === undefined ? revokedSerials() : revoked, now, ...(roots ? { roots } : {}) });
  // A failed attestation still keeps the key, if it could be read: the phone still works, it only counts zero.
  let publicKey = r.publicKey;
  if (!publicKey) {
    try { publicKey = new crypto.X509Certificate(Buffer.from(String(chain?.[0] || ''), 'base64')).publicKey.export({ type: 'spki', format: 'pem' }); }
    catch { return { ok: false, code: 400, error: r.reason || 'the key could not be read' }; }
  }
  db.run(`UPDATE device_keys SET active = 0 WHERE device = :d`, { ':d': d });
  const id = db.insert(`INSERT INTO device_keys (device, public_key, chain, attest_ok, level, boot, locked, reason, revocation_checked, strongbox, active, created_at)
    VALUES (:d, :k, :c, :ok, :lv, :bt, :lk, :rs, :rc, :sb, 1, :now)`,
    { ':d': d, ':k': publicKey, ':c': JSON.stringify(chain || []).slice(0, 40_000), ':ok': r.ok ? 1 : 0, ':lv': r.level || null, ':bt': r.bootState || null,
      ':lk': r.locked ? 1 : 0, ':rs': r.reason || null, ':rc': r.revocationChecked ? 1 : 0, ':sb': strongbox ? 1 : 0, ':now': now });
  console.log(`[device-proof] ${d}: signing key kept, attestation ${r.ok ? `passed (${r.level})` : `failed: ${r.reason}`}`);
  return { ok: true, attest_ok: r.ok, level: r.level || null, reason: r.reason || '', key_id: id };
}

/** This device's key as the hub has it: { have, attest_ok, level, reason, fingerprint }. */
export function keyState(device, { db = { get, run } } = {}) {
  ensureSchema(db);
  const k = db.get(`SELECT * FROM device_keys WHERE device = :d AND active = 1 ORDER BY id DESC LIMIT 1`, { ':d': String(device || '') });
  if (!k) return { have: false };
  return { have: true, attest_ok: !!k.attest_ok, level: k.level, reason: k.reason || '', strongbox: !!k.strongbox,
    // SHA-256 of the key's SubjectPublicKeyInfo, as the phone works it out from its own key.
    fingerprint: spkiFingerprint(k.public_key) };
}

// ---- Manifests ----

/** Takes one manifest from a device. Stored whatever the check says; only ok ones make events signed. */
export function takeManifest(device, { body, sig } = {}, { db = { get, run, insert }, now = Date.now() } = {}) {
  ensureSchema(db);
  const d = String(device || '');
  const text = String(body || '');
  if (!d || !text || !sig) return { ok: false, code: 400, error: 'device, body and sig are needed' };
  if (text.length > LIMITS.body) return { ok: false, code: 413, error: 'manifest too big' };
  const k = db.get(`SELECT id, public_key FROM device_keys WHERE device = :d AND active = 1 ORDER BY id DESC LIMIT 1`, { ':d': d });
  if (!k) return { ok: false, code: 409, error: 'no signing key for this device yet' };
  const hash = manifestHash(text);
  const seen = db.get(`SELECT id, ok, reason FROM device_manifests WHERE device = :d AND hash = :h`, { ':d': d, ':h': hash });
  if (seen) return { ok: true, verified: !!seen.ok, reason: seen.reason || '', again: true };
  // The chain goes on from the last manifest this key really signed (a forged one cannot break it).
  const last = db.get(`SELECT hash FROM device_manifests WHERE key_id = :k AND sig_ok = 1 ORDER BY id DESC LIMIT 1`, { ':k': k.id });
  const c = checkManifest({ body: text, sig, device: d, publicKey: k.public_key, lastHash: last?.hash || null, now });
  const id = db.insert(`INSERT INTO device_manifests (device, key_id, minute, body, sig, hash, prev, ok, sig_ok, reason, received_at)
    VALUES (:d, :k, :m, :b, :s, :h, :p, :ok, :so, :r, :now)`,
    { ':d': d, ':k': k.id, ':m': c.m?.minute ?? null, ':b': text, ':s': String(sig).slice(0, 400), ':h': hash, ':p': c.m?.prev ?? null,
      ':ok': c.ok ? 1 : 0, ':so': c.sigOk ? 1 : 0, ':r': c.reason || null, ':now': now });
  if (c.ok) for (const it of c.m.items) db.run(`INSERT INTO manifest_items (manifest_id, kind, hash) VALUES (:id, :k, :h)`, { ':id': id, ':k': it.kind, ':h': it.hash });
  if (!c.ok) console.warn(`[device-proof] ${d}: manifest not verified: ${c.reason}`);
  return { ok: true, verified: c.ok, reason: c.reason || '' };
}

// ---- Is an event signed (step 4) ----

/** Pure: the item hash worked out again from a stored voice turn event's data, or null. */
export function eventItemHash(data) {
  let d = data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return null; } }
  const ctx = d?.context || {};
  const key = ctx.turn_key;
  // The phone's own words: kept beside the hub's hearing when the two differ, else they are the text.
  const words = ctx.phone_text || d?.text;
  if (!key || !words) return null;
  return itemHash('turn', key, words);
}

/**
 * Whether this event (a row with data, or its data) is signed: its hash is in a verified manifest
 * from the device it names, under a key whose attestation passed.
 */
export function eventSigned(row, { db = { get, run } } = {}) {
  ensureSchema(db);
  let d = row?.data ?? row;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return false; } }
  const h = eventItemHash(d);
  if (!h) return false;
  const device = String(d?.context?.device_id || '');
  const hit = db.get(`SELECT 1 AS yes FROM manifest_items i
      JOIN device_manifests m ON m.id = i.manifest_id AND m.ok = 1
      JOIN device_keys k ON k.id = m.key_id AND k.attest_ok = 1
      WHERE i.hash = :h AND m.device = :dev LIMIT 1`, { ':h': h, ':dev': device });
  return !!hit;
}

/** Counts for Settings and the dividend page. */
export function proofStats(device = null, { db = { get, run } } = {}) {
  ensureSchema(db);
  const where = device ? 'WHERE device = :d' : '';
  const p = device ? { ':d': String(device) } : {};
  const m = db.get(`SELECT SUM(ok) AS ok, COUNT(*) AS n, MAX(received_at) AS last FROM device_manifests ${where}`, p) || {};
  const items = db.get(`SELECT COUNT(*) AS n FROM manifest_items i JOIN device_manifests m ON m.id = i.manifest_id AND m.ok = 1 ${device ? 'AND m.device = :d' : ''}`, p) || {};
  return { manifests: Number(m.n || 0), verified: Number(m.ok || 0), signed_items: Number(items.n || 0), last: m.last || null,
    key: device ? keyState(device, { db }) : undefined };
}



// ---- For the owner: what a key's chain holds, and a fresh try (board 1245) ----

/**
 * The active key's stored chain, one line per certificate (subject, issuer, dates, serial), and the
 * check run again on it now. The challenge was used up at pairing, so this second run cannot check
 * it: it only shows what the rest of the check says today, and nothing is stored.
 */
export function chainInfo(device, { db = { get, run }, now = Date.now(), revoked, roots } = {}) {
  ensureSchema(db);
  const k = db.get(`SELECT id, chain, attest_ok, reason, created_at FROM device_keys WHERE device = :d AND active = 1 ORDER BY id DESC LIMIT 1`, { ':d': String(device || '') });
  if (!k) return { have: false };
  let chain = [];
  try { chain = JSON.parse(k.chain || '[]'); } catch {}
  const certs = chain.map((b, i) => {
    try {
      const c = new crypto.X509Certificate(Buffer.from(String(b), 'base64'));
      return { n: i + 1, subject: c.subject.replace(/\n/g, ', '), issuer: c.issuer.replace(/\n/g, ', '), notBefore: c.validFrom, notAfter: c.validTo,
        expired: Date.parse(c.validTo) < now, serial: c.serialNumber.toLowerCase() };
    } catch { return { n: i + 1, error: 'could not be read' }; }
  });
  const again = verifyChain(chain, { challenge: null, revoked: revoked === undefined ? revokedSerials() : revoked, now, ...(roots ? { roots } : {}) });
  return { have: true, key_id: k.id, created_at: k.created_at, attest_ok: !!k.attest_ok, reason: k.reason || '', certs,
    recheck: { ok: again.ok, reason: again.reason || '', level: again.level || null, boot: again.bootState || null, challenge_checked: false } };
}

/**
 * Lets a device whose key failed the check make a new one: the failed key stops being active, so the
 * phone's next manifest is told the hub has no key (409) and it pairs again with a fresh challenge,
 * which then gets the whole check. A key that passed is left alone.
 */
export function retryKey(device, { db = { get, run } } = {}) {
  ensureSchema(db);
  const k = db.get(`SELECT id, attest_ok FROM device_keys WHERE device = :d AND active = 1 ORDER BY id DESC LIMIT 1`, { ':d': String(device || '') });
  if (!k) return { ok: false, code: 404, error: 'no key for this device' };
  if (k.attest_ok) return { ok: false, code: 409, error: 'this key passed; nothing to retry' };
  db.run(`UPDATE device_keys SET active = 0 WHERE id = :id`, { ':id': k.id });
  console.log(`[device-proof] ${device}: failed key ${k.id} set aside; the device pairs again with a fresh challenge`);
  return { ok: true, key_id: k.id };
}

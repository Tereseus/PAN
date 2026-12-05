// Proof that a phone's signing key lives in real hardware on an unmodified phone (board 1245, layer 2
// of docs/SIGNING-PLAN.md). At pairing the phone makes its signing key with the hub's one time
// challenge inside it, and sends the key's certificate chain (Android Key Attestation). This file
// checks that chain; device-proof.js keeps the result.
//
// The checks, in order:
//   1. every certificate is signed by the next one, and all are in date;
//   2. the last one carries Google's attestation root key (attestation-roots.json, Google's own list
//      from https://android.googleapis.com/attestation/root; matched by public key, so re-issued
//      root certificates with the same key pass);
//   3. none is on Google's revocation list (https://android.googleapis.com/attestation/status,
//      read again once a day; when it cannot be read the check says so and is not failed for it);
//   4. the attestation record (extension 1.3.6.1.4.1.11129.2.1.17 in the first certificate that
//      has it) holds the hub's challenge;
//   5. the key's security level is TEE or StrongBox, not software (an emulator's key is software);
//   6. the bootloader is locked and verified boot says Verified (a rooted phone fails here).
//
// Pure apart from verifyChain's optional `now` and `revoked`. Never throws: a bad chain is a result
// with ok false and a reason in plain words.

import { X509Certificate } from 'crypto';
import { readFileSync } from 'fs';

// ---- A small DER reader: just what the certificate and the attestation record need ----

/** Reads one TLV at `pos`. Returns { cls, constructed, tag, start, len, end } (start = value start). */
export function readTlv(buf, pos = 0) {
  if (pos >= buf.length) throw new Error('DER: past the end');
  const b0 = buf[pos++];
  const cls = b0 >> 6;
  const constructed = !!(b0 & 0x20);
  let tag = b0 & 0x1f;
  if (tag === 0x1f) {
    // High tag number form: base 128, top bit set on every byte but the last.
    tag = 0;
    let b;
    do { b = buf[pos++]; tag = (tag * 128) + (b & 0x7f); } while (b & 0x80);
  }
  let len = buf[pos++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('DER: bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = (len * 256) + buf[pos++];
  }
  if (pos + len > buf.length) throw new Error('DER: length past the end');
  return { cls, constructed, tag, start: pos, len, end: pos + len };
}

/** The TLVs directly inside a constructed TLV. */
export function children(buf, tlv) {
  const out = [];
  let p = tlv.start;
  while (p < tlv.end) { const t = readTlv(buf, p); out.push(t); p = t.end; }
  return out;
}

const intOf = (buf, t) => { let v = 0; for (let i = t.start; i < t.end; i++) v = v * 256 + buf[i]; return v; };

export const ATTESTATION_OID = '1.3.6.1.4.1.11129.2.1.17';
function oidString(buf, t) {
  const b = buf.subarray(t.start, t.end);
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } }
  return parts.join('.');
}

/** The value (DER bytes) of an extension of a certificate, or null. */
export function extensionValue(der, oid) {
  const cert = readTlv(der, 0);
  const tbs = children(der, cert)[0];
  for (const t of children(der, tbs)) {
    if (t.cls === 2 && t.tag === 3) {   // [3] EXPLICIT Extensions
      const exts = children(der, t)[0];
      for (const ext of children(der, exts)) {
        const parts = children(der, ext);
        if (oidString(der, parts[0]) !== oid) continue;
        const val = parts[parts.length - 1];   // OCTET STRING (critical BOOLEAN may sit between)
        return der.subarray(val.start, val.end);
      }
    }
  }
  return null;
}

// Security levels (KeyDescription SecurityLevel) and verified boot states (RootOfTrust).
const LEVELS = { 0: 'software', 1: 'tee', 2: 'strongbox' };
const BOOT = { 0: 'verified', 1: 'self_signed', 2: 'unverified', 3: 'failed' };
const ROOT_OF_TRUST_TAG = 704;

/** Pure: the attestation record's parts that matter here, from the extension's value. */
export function parseKeyDescription(ext) {
  const top = readTlv(ext, 0);
  const f = children(ext, top);
  const out = {
    version: intOf(ext, f[0]),
    attestationLevel: LEVELS[intOf(ext, f[1])] || 'unknown',
    keymasterLevel: LEVELS[intOf(ext, f[3])] || 'unknown',
    challenge: Buffer.from(ext.subarray(f[4].start, f[4].end)),
    rootOfTrust: null,
  };
  // RootOfTrust is [704] in hardwareEnforced (f[7]); look in softwareEnforced (f[6]) too.
  for (const list of [f[7], f[6]]) {
    if (!list) continue;
    for (const item of children(ext, list)) {
      if (item.cls === 2 && item.tag === ROOT_OF_TRUST_TAG) {
        const seq = children(ext, item)[0];
        const r = children(ext, seq);
        out.rootOfTrust = {
          deviceLocked: ext[r[1].start] !== 0,
          bootState: BOOT[intOf(ext, r[2])] || 'unknown',
        };
        break;
      }
    }
    if (out.rootOfTrust) break;
  }
  return out;
}

// ---- Google's roots and revocations ----

let _roots = null;
/** The root public keys (SPKI DER, base64) from attestation-roots.json. */
export function googleRootKeys() {
  if (_roots) return _roots;
  try {
    const pems = JSON.parse(readFileSync(new URL('./attestation-roots.json', import.meta.url), 'utf8'));
    _roots = pems.map((p) => new X509Certificate(p).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  } catch { _roots = []; }
  return _roots;
}

const serialHex = (c) => String(c.serialNumber || '').toLowerCase().replace(/^0+/, '');

/**
 * Checks a chain (base64 DER certificates, the key's own first). Options: challenge (Buffer, the
 * hub's), roots (SPKI base64 list, Google's by default), revoked (a Set of serials in lower hex, or
 * null when the list could not be read), now.
 * Returns { ok, reason, level, bootState, locked, publicKey (SPKI PEM of the key), revocationChecked }.
 */
export function verifyChain(chainB64, { challenge, roots = googleRootKeys(), revoked = null, now = Date.now() } = {}) {
  const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
  let certs;
  try {
    if (!Array.isArray(chainB64) || chainB64.length < 2 || chainB64.length > 10) return fail('the chain has the wrong number of certificates');
    certs = chainB64.map((b) => new X509Certificate(Buffer.from(String(b), 'base64')));
  } catch { return fail('a certificate in the chain could not be read'); }
  // 1. Each is signed by the next, and in date.
  for (let i = 0; i < certs.length; i++) {
    const c = certs[i];
    if (Date.parse(c.validFrom) > now + 86_400_000 || Date.parse(c.validTo) < now) return fail(`certificate ${i + 1} is out of date`);
    const issuer = certs[i + 1] || c;
    try { if (!c.verify(issuer.publicKey)) return fail(`certificate ${i + 1} is not signed by the next one`); }
    catch { return fail(`certificate ${i + 1} could not be checked`); }
  }
  // 2. Google's root key.
  const rootKey = certs[certs.length - 1].publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  if (!roots.includes(rootKey)) return fail('the chain does not end in Google\'s attestation root (an emulator, or a phone without hardware attestation)');
  // 3. Revocations.
  if (revoked) {
    for (const c of certs) if (revoked.has(serialHex(c))) return fail('a certificate in the chain has been revoked by Google');
  }
  // 4 to 6. The attestation record.
  let desc = null;
  for (const c of certs) {
    const ext = extensionValue(c.raw, ATTESTATION_OID);
    if (ext) { try { desc = parseKeyDescription(ext); } catch { return fail('the attestation record could not be read'); } break; }
  }
  if (!desc) return fail('the chain has no attestation record');
  const base = { level: desc.attestationLevel, bootState: desc.rootOfTrust?.bootState || 'unknown', locked: !!desc.rootOfTrust?.deviceLocked, revocationChecked: !!revoked };
  if (challenge && !desc.challenge.equals(Buffer.from(challenge))) return fail('the challenge in the key is not the hub\'s', base);
  if (desc.attestationLevel === 'software' || desc.attestationLevel === 'unknown') return fail('the key is a software key, not in the phone\'s security chip (an emulator)', base);
  if (!desc.rootOfTrust) return fail('the record does not say how the phone booted', base);
  if (!desc.rootOfTrust.deviceLocked) return fail('the phone\'s bootloader is unlocked', base);
  if (desc.rootOfTrust.bootState !== 'verified') return fail(`the phone did not boot verified (${desc.rootOfTrust.bootState})`, base);
  let publicKey;
  try { publicKey = certs[0].publicKey.export({ type: 'spki', format: 'pem' }); }
  catch { return fail('the key could not be read', base); }
  return { ok: true, reason: '', ...base, publicKey };
}

// ---- Google's revocation list, read once a day ----

const STATUS_URL = 'https://android.googleapis.com/attestation/status';
let _revoked = { set: null, at: 0 };
/** The revoked serials (lower hex), or null when the list has not been read. Refreshes in the background. */
export function revokedSerials({ fetchFn = globalThis.fetch, now = Date.now() } = {}) {
  if (now - _revoked.at > 24 * 3_600_000) {
    _revoked.at = now;   // one try a day, even when it fails
    fetchFn(STATUS_URL, { signal: AbortSignal.timeout(15_000) })
      .then((r) => r.json())
      .then((j) => {
        const set = new Set(Object.keys(j?.entries || {}).map((s) => s.toLowerCase().replace(/^0+/, '')));
        _revoked = { set, at: Date.now() };
        console.log(`[attestation] Google's revocation list read: ${set.size} entries`);
      })
      .catch((e) => console.warn('[attestation] could not read Google\'s revocation list:', e.message));
  }
  return _revoked.set;
}

// Device signing (board 1245): the attestation check, manifests and their chain, and whether an
// event counts as signed. Made-up chains from fixtures/attestation (make.mjs); an in-memory database.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import crypto, { X509Certificate } from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { verifyChain, googleRootKeys, parseKeyDescription, extensionValue, ATTESTATION_OID, datesOk, factoryProvisioned } from '../attestation.js';
import {
  itemHash, manifestHash, parseManifest, checkManifest, ensureSchema, _resetSchemaForTests,
  newChallenge, registerKey, keyState, takeManifest, eventSigned, eventItemHash, proofStats, chainInfo, retryKey,
} from '../device-proof.js';

const F = JSON.parse(readFileSync(new URL('./fixtures/attestation/chains.json', import.meta.url), 'utf8'));
const CH = Buffer.from(F.challenge, 'base64');
const ROOT = new X509Certificate(F.root).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const NOW = Date.parse('2027-01-01T00:00:00Z');
const check = (name, o = {}) => verifyChain(F.chains[name], { challenge: CH, roots: [ROOT], revoked: new Set(), now: NOW, ...o });

describe('attestation (layer 2)', () => {
  it('passes a StrongBox key on a locked, verified phone', () => {
    const r = check('good');
    expect(r.ok).toBe(true);
    expect(r.level).toBe('strongbox');
    expect(r.locked).toBe(true);
    expect(r.bootState).toBe('verified');
    expect(r.publicKey).toMatch(/BEGIN PUBLIC KEY/);
  });
  it('passes a TEE key too', () => { expect(check('tee')).toMatchObject({ ok: true, level: 'tee' }); });
  it('fails a software key (an emulator)', () => { expect(check('software')).toMatchObject({ ok: false, level: 'software' }); });
  it('fails an unlocked bootloader (a rooted phone)', () => { expect(check('unlocked').reason).toMatch(/unlocked/); });
  it('fails a key made with another challenge', () => { expect(check('otherchallenge').reason).toMatch(/challenge/); });
  it('fails a chain whose links do not sign each other', () => { expect(check('broken').reason).toMatch(/does not name the next/);
    // The right name on another key: the names chain, the signature does not.
    expect(check('impostor').reason).toMatch(/not signed by the next/);
  });
  it('fails a chain that does not end in the trusted root', () => {
    expect(check('emulator3').reason).toMatch(/Google/);
    expect(check('emulator').reason).toMatch(/wrong number/);   // two certificates: Google's verifier wants three or more
    expect(check('good', { roots: googleRootKeys() }).reason).toMatch(/Google/);
  });
  it('fails a revoked certificate', () => {
    const serial = new X509Certificate(Buffer.from(F.chains.good[0], 'base64')).serialNumber.toLowerCase().replace(/^0+/, '');
    expect(check('good', { revoked: new Set([serial]) }).reason).toMatch(/revoked/);
  });
  it('fails out of date and garbage', () => {
    expect(check('good', { now: Date.parse('2100-01-01') }).reason).toMatch(/out of date/);
    expect(verifyChain(['nope', 'nope'], { roots: [ROOT] }).ok).toBe(false);
    expect(verifyChain([], { roots: [ROOT] }).ok).toBe(false);
  });
  // Shaped like the test Pixel 6 Pro's real chain (Dec 5 2026): four certificates written in at the
  // factory (StrongBox, serial numbers in the names), ending in the old copy of Google's root, which
  // ended May 24 2026. Here the batch intermediate has ended too, which Google also lets pass.
  it('passes a factory chain whose root copy and intermediate have ended, as Google does', () => {
    const r = check('factory');
    expect(r).toMatchObject({ ok: true, level: 'strongbox', locked: true, bootState: 'verified' });
    const certs = F.chains.factory.map((b) => new X509Certificate(Buffer.from(b, 'base64')));
    expect(factoryProvisioned(certs)).toBe(true);
    expect(Date.parse(certs[3].validTo)).toBeLessThan(NOW);   // the root copy has ended
    expect(Date.parse(certs[2].validTo)).toBeLessThan(NOW);   // so has the intermediate
    expect(Date.parse(certs[0].validTo)).toBeLessThan(NOW);   // the leaf's own dates are never read
  });
  it('still fails a factory chain with a certificate not started yet, and every other check on it', () => {
    expect(check('factorysoon').reason).toMatch(/certificate 2 is not valid yet/);
    expect(check('factory', { challenge: Buffer.from('some-other-challenge-for-tests-0') }).reason).toMatch(/challenge/);
    expect(check('factory', { roots: googleRootKeys() }).reason).toMatch(/Google/);
    const serial = new X509Certificate(Buffer.from(F.chains.factory[2], 'base64')).serialNumber.toLowerCase().replace(/^0+/, '');
    expect(check('factory', { revoked: new Set([serial]) }).reason).toMatch(/revoked/);
  });
  it('fails a remotely provisioned chain past its end date, and passes it inside it', () => {
    const certs = F.chains.rkp.map((b) => new X509Certificate(Buffer.from(b, 'base64')));
    expect(factoryProvisioned(certs)).toBe(false);
    expect(check('rkp').reason).toMatch(/certificate 2 is out of date/);
    expect(check('rkp', { now: Date.parse('2026-11-20T00:00:00Z') })).toMatchObject({ ok: true });
  });
  it('reads dates the way Google\'s verifier does', () => {
    const c = { validFrom: 'Jan  1 00:00:00 2020 GMT', validTo: 'Jan  1 00:00:00 2021 GMT' };
    const soon = { validFrom: 'Jan  1 00:00:00 2030 GMT', validTo: 'Jan  1 00:00:00 2040 GMT' };
    expect(datesOk(c, 0, 4, { now: NOW })).toBe('');                       // the leaf: never
    expect(datesOk(soon, 3, 4, { now: NOW })).toBe('');                    // the root: never
    expect(datesOk(c, 1, 4, { now: NOW })).toMatch(/out of date/);         // ended, not factory
    expect(datesOk(c, 1, 4, { now: NOW, factory: true })).toBe('');        // ended, factory
    expect(datesOk(soon, 2, 4, { now: NOW, factory: true })).toMatch(/not valid yet/);   // no allowance
  });
  it('ships Google\'s two roots', () => { expect(googleRootKeys().length).toBe(2); });
  it('reads the record from the certificate', () => {
    const der = new X509Certificate(Buffer.from(F.chains.good[0], 'base64')).raw;
    const d = parseKeyDescription(extensionValue(der, ATTESTATION_OID));
    expect(d.challenge.equals(CH)).toBe(true);
    expect(d.rootOfTrust).toEqual({ deviceLocked: true, bootState: 'verified' });
  });
});

// node:sqlite behind the same small run/get/insert the hub's db.js gives.
function memDb() {
  const db = new DatabaseSync(':memory:');
  return {
    run: (sql, p = {}) => db.prepare(sql).run(p),
    get: (sql, p = {}) => db.prepare(sql).get(p),
    all: (sql, p = {}) => db.prepare(sql).all(p),
    insert: (sql, p = {}) => Number(db.prepare(sql).run(p).lastInsertRowid),
  };
}
const phoneKey = crypto.createPrivateKey(F.phoneKey);
const sign = (body) => crypto.sign('sha256', Buffer.from(body, 'utf8'), phoneKey).toString('base64url');
const manifest = (device, minute, prev, items) =>
  ['pan-manifest-1', `device ${device}`, `minute ${minute}`, `prev ${prev}`, ...items.map((h) => `item turn ${h}`)].join('\n');

describe('manifests (layer 1) and signed events (step 4)', () => {
  let db;
  const DEV = 'pixel-6-pro';
  beforeEach(() => { db = memDb(); _resetSchemaForTests(); ensureSchema(db); });

  it('parses and refuses manifests', () => {
    const h = itemHash('turn', 'k1', 'hello');
    expect(parseManifest(manifest(DEV, 5, '-', [h]))).toMatchObject({ device: DEV, minute: 5, prev: '-', items: [{ kind: 'turn', hash: h }] });
    expect(parseManifest('hello').error).toBeTruthy();
    expect(parseManifest(manifest(DEV, 5, '-', []) + '\nrm -rf /').error).toBeTruthy();
  });

  it('checks the signature and the chain', () => {
    const pub = crypto.createPublicKey(phoneKey).export({ type: 'spki', format: 'pem' });
    const m1 = manifest(DEV, 10, '-', [itemHash('turn', 'a', 'one')]);
    expect(checkManifest({ body: m1, sig: sign(m1), device: DEV, publicKey: pub, lastHash: null, now: NOW }).ok).toBe(true);
    const m2 = manifest(DEV, 11, manifestHash(m1), [itemHash('turn', 'b', 'two')]);
    expect(checkManifest({ body: m2, sig: sign(m2), device: DEV, publicKey: pub, lastHash: manifestHash(m1), now: NOW }).ok).toBe(true);
    // Reordered or one dropped: the chain says so.
    expect(checkManifest({ body: m2, sig: sign(m2), device: DEV, publicKey: pub, lastHash: null, now: NOW }).reason).toMatch(/start the chain/);
    // Edited after signing.
    expect(checkManifest({ body: m1.replace('minute 10', 'minute 12'), sig: sign(m1), device: DEV, publicKey: pub, lastHash: null, now: NOW }).ok).toBe(false);
    // Another device's key does not take it.
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' });
    expect(checkManifest({ body: m1, sig: sign(m1), device: DEV, publicKey: other, lastHash: null, now: NOW }).reason).toMatch(/signature/);
  });

  it('pairs, takes a chain of manifests, and signs exactly the events in them', () => {
    // registerKey checks the challenge it handed out; put the fixtures' one in its place.
    const r = registerWith(db, DEV, 'good');
    expect(r).toMatchObject({ ok: true, attest_ok: true, level: 'strongbox' });
    expect(keyState(DEV, { db })).toMatchObject({ have: true, attest_ok: true, strongbox: true });
    // The fingerprint the phone works out from its own key (SHA-256 of the SPKI DER, 16 hex).
    const spki = crypto.createPublicKey(phoneKey).export({ type: 'spki', format: 'der' });
    expect(keyState(DEV, { db }).fingerprint).toBe(crypto.createHash('sha256').update(spki).digest('hex').slice(0, 16));

    const ev = (key, words, extra = {}) => ({ data: JSON.stringify({ text: words, context: { device_id: DEV, turn_key: key, ...extra } }) });
    const e1 = ev('k1', 'what time is it');
    const e2 = ev('k2', 'Pen, call mum', { phone_text: 'Pan, call mum' });   // the hub heard it differently
    const m1 = manifest(DEV, 100, '-', [itemHash('turn', 'k1', 'what time is it'), itemHash('turn', 'k2', 'Pan, call mum')]);
    expect(takeManifest(DEV, { body: m1, sig: sign(m1) }, { db, now: NOW })).toMatchObject({ ok: true, verified: true });
    expect(eventSigned(e1, { db })).toBe(true);
    expect(eventSigned(e2, { db })).toBe(true);
    // An edited event, a made-up one, and the same words from another device count zero.
    expect(eventSigned(ev('k1', 'what time is it now'), { db })).toBe(false);
    expect(eventSigned(ev('k9', 'something never said'), { db })).toBe(false);
    expect(eventSigned({ data: JSON.stringify({ text: 'what time is it', context: { device_id: 'other', turn_key: 'k1' } }) }, { db })).toBe(false);
    // Sent twice: taken once.
    expect(takeManifest(DEV, { body: m1, sig: sign(m1) }, { db, now: NOW })).toMatchObject({ again: true, verified: true });
    // The next minute chains on; one with a missing link is kept but proves nothing.
    const m2 = manifest(DEV, 101, manifestHash(m1), [itemHash('turn', 'k3', 'three')]);
    expect(takeManifest(DEV, { body: m2, sig: sign(m2) }, { db, now: NOW }).verified).toBe(true);
    const lost = manifest(DEV, 103, 'f'.repeat(64), [itemHash('turn', 'k4', 'four')]);
    expect(takeManifest(DEV, { body: lost, sig: sign(lost) }, { db, now: NOW })).toMatchObject({ verified: false });
    expect(eventSigned(ev('k4', 'four'), { db })).toBe(false);
    // A forged manifest (bad signature) cannot break the chain for the next real one.
    const forged = manifest(DEV, 104, manifestHash(lost), [itemHash('turn', 'k5', 'five')]);
    expect(takeManifest(DEV, { body: forged, sig: sign('something else') }, { db, now: NOW }).verified).toBe(false);
    const m5 = manifest(DEV, 105, manifestHash(lost), [itemHash('turn', 'k6', 'six')]);
    expect(takeManifest(DEV, { body: m5, sig: sign(m5) }, { db, now: NOW }).verified).toBe(true);
    expect(proofStats(DEV, { db })).toMatchObject({ manifests: 5, verified: 3, signed_items: 4 });
  });

  it('a phone that fails attestation keeps working but its events count zero', () => {
    const r = registerWith(db, DEV, 'software');
    expect(r).toMatchObject({ ok: true, attest_ok: false });
    const m1 = manifest(DEV, 100, '-', [itemHash('turn', 'k1', 'hi')]);
    expect(takeManifest(DEV, { body: m1, sig: sign(m1) }, { db, now: NOW }).verified).toBe(true);
    expect(eventSigned({ data: JSON.stringify({ text: 'hi', context: { device_id: DEV, turn_key: 'k1' } }) }, { db })).toBe(false);
  });

  it('shows the owner a stored chain, and lets a failed key pair again', () => {
    registerWith(db, DEV, 'rkp');   // ended Dec 1 2026: fails at NOW
    const info = chainInfo(DEV, { db, now: NOW, revoked: new Set(), roots: [ROOT] });
    expect(info).toMatchObject({ have: true, attest_ok: false, recheck: { ok: false, challenge_checked: false } });
    expect(info.certs).toHaveLength(4);
    expect(info.certs[1]).toMatchObject({ n: 2, subject: 'CN=Test RKP Key, O=StrongBox', expired: true });
    expect(chainInfo('nobody', { db }).have).toBe(false);
    // The failed key is set aside: the next manifest is told there is no key, so the phone pairs again.
    expect(retryKey(DEV, { db })).toMatchObject({ ok: true });
    expect(keyState(DEV, { db }).have).toBe(false);
    const m = manifest(DEV, 100, '-', []);
    expect(takeManifest(DEV, { body: m, sig: sign(m) }, { db, now: NOW }).code).toBe(409);
    // A key that passed is never set aside.
    registerWith(db, DEV, 'factory');
    expect(keyState(DEV, { db })).toMatchObject({ have: true, attest_ok: true });
    expect(retryKey(DEV, { db })).toMatchObject({ ok: false, code: 409 });
    expect(keyState(DEV, { db }).have).toBe(true);
  });

  it('refuses a key with no challenge asked first, and a manifest before any key', () => {
    expect(registerKey('nobody', { chain: F.chains.good }, { db, now: NOW, revoked: new Set() })).toMatchObject({ ok: false, code: 409 });
    expect(takeManifest('nobody', { body: manifest('nobody', 1, '-', []), sig: 'x' }, { db, now: NOW })).toMatchObject({ ok: false, code: 409 });
  });

  it('works the item hash out from a stored event', () => {
    expect(eventItemHash({ text: 'a', context: { turn_key: 'k' } })).toBe(itemHash('turn', 'k', 'a'));
    expect(eventItemHash({ text: 'heard', context: { turn_key: 'k', phone_text: 'said' } })).toBe(itemHash('turn', 'k', 'said'));
    expect(eventItemHash({ text: 'a', context: {} })).toBe(null);
  });
});

// registerKey with the fixtures' challenge: the hub's own challenge store is filled by newChallenge,
// so the test swaps the stored value for the one the fixtures were made with.
import * as proof from '../device-proof.js';
function registerWith(db, device, chain) {
  proof._setChallengeForTests(device, CH, NOW);
  return registerKey(device, { chain: F.chains[chain], strongbox: true }, { db, now: NOW, revoked: new Set(), roots: [ROOT] });
}

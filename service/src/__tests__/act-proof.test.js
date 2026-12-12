// Board 1339: a risky act runs only with his Allow plus fingerprint, signed by his phone's key.
// Standalone: node service/src/__tests__/act-proof.test.js
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { checkApproval, questionHash, approvalText } from '../act-proof.js';
import { plainFromScores } from '../risk-ask.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const q = 'Shall I tap "Pay now" in Revolut?';
const h = questionHash(q), now = Date.now();
const sign = (text) => crypto.sign('sha256', Buffer.from(text), privateKey).toString('base64');   // DER, as Android's SHA256withECDSA
const sig = sign(approvalText('pixel-10-pro', h, now));
assert.equal(checkApproval({ device: 'pixel-10-pro', qHash: h, at: now, sig, publicKey: pem, heldQ: q, now }).ok, true, 'good');
assert.equal(checkApproval({ device: 'pixel-10-pro', qHash: h, at: now, sig, publicKey: pem, heldQ: 'Shall I tap "Delete"?', now }).ok, false, 'another question');
assert.equal(checkApproval({ device: 'other-phone', qHash: h, at: now, sig, publicKey: pem, heldQ: q, now }).ok, false, 'another device');
assert.equal(checkApproval({ device: 'pixel-10-pro', qHash: h, at: now, sig, publicKey: pem, heldQ: q, now: now + 5 * 60_000 }).ok, false, 'too old');
assert.equal(checkApproval({ device: 'pixel-10-pro', qHash: h, at: now, sig, publicKey: pem, heldQ: null, now }).ok, false, 'nothing held');
const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' });
assert.equal(checkApproval({ device: 'pixel-10-pro', qHash: h, at: now, sig, publicKey: other, heldQ: q, now }).ok, false, 'not his key');
assert.equal(plainFromScores([{ cls: 'plain', s: 0.8 }, { cls: 'risky', s: 0.7 }]), true);
assert.equal(plainFromScores([{ cls: 'plain', s: 0.72 }, { cls: 'risky', s: 0.7 }]), false, 'a close call is risky');
console.log('act-proof ok');

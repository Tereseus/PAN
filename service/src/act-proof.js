// His Allow tap with his fingerprint, proven (board 1339, the owner Dec 9 2026). A risky held act
// (risk-ask.js) is not done on a spoken yes: his phone asks for his fingerprint, then signs
// "approve\n<device>\n<hash of ΠAN's question>\n<time>" with its hardware key (DeviceProof.kt, the
// same key as the dividend's signed turns), and the hub checks it against that device's key before
// the held act may run. A signature is good for one act, for APPROVE_MS.
import crypto from 'crypto';

export const APPROVE_MS = 2 * 60_000;   // how long a proven approval waits for the act to run
export const CLOCK_SLACK_MS = 2 * 60_000;

export const questionHash = (q) => crypto.createHash('sha256').update(String(q || ''), 'utf8').digest('hex');
export const approvalText = (device, qHash, at) => `approve\n${device}\n${qHash}\n${at}`;

/** Pure: whether a signed approval is good. { ok, reason }. */
export function checkApproval({ device, qHash, at, sig, publicKey, heldQ, now = Date.now() }) {
  if (!device || !qHash || !sig || !publicKey) return { ok: false, reason: 'missing parts' };
  if (!heldQ) return { ok: false, reason: 'nothing is waiting for a yes on this device' };
  if (questionHash(heldQ) !== qHash) return { ok: false, reason: 'not the question that is waiting' };
  const t = Number(at);
  if (!Number.isFinite(t) || Math.abs(now - t) > CLOCK_SLACK_MS) return { ok: false, reason: 'too old or from the future' };
  let good = false;
  try { good = crypto.verify('sha256', Buffer.from(approvalText(device, qHash, t), 'utf8'), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(String(sig), 'base64')); } catch { good = false; }
  return good ? { ok: true } : { ok: false, reason: 'signature does not match this phone\'s key' };
}

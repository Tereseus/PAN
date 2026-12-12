// Device signing routes (device-proof.js, board 1245), mounted at /api/v1/device-proof by routes/api.js.
// The device is the one asking (the same rule as /query/stream: a person's device by its PAN Link
// key, the owner's by its device header), never a body field.
//   GET  /challenge  -> { challenge }            one time, 10 minutes, for making the key
//   POST /key        { chain, strongbox }        the key's certificate chain; the attestation check
//   GET  /key        -> { have, attest_ok, ... } what the hub has for this device
//   POST /manifest   { body, sig }               one signed minute
//   GET  /stats      -> counts                   for Settings and the dividend page
//   GET  /chain?device=   the owner only: the stored chain's certificates and the check run again
//   POST /retry?device=   the owner only: a key that failed is set aside, the device pairs again

import { Router } from 'express';
import { newChallenge, registerKey, keyState, takeManifest, proofStats, chainInfo, retryKey } from '../device-proof.js';

const router = Router();

function deviceOf(req) {
  const person = req.user?.person ? req.user : null;
  return person ? `person${person.id}-${String(req.panLinkDevice?.id || 'device')}`
    : (req.headers['x-device-id'] || req.headers['x-device-name'] || null);
}

// His Allow tap with his fingerprint for a risky held act (act-proof.js, board 1339):
// { q_hash, at, sig } signed by this phone's key; the act then runs on his yes.
router.post('/approve', async (req, res) => {
  try {
    const d = deviceOf(req);
    if (!d) return res.status(400).json({ ok: false, error: 'no device' });
    const [{ checkApproval }, st, { get }] = await Promise.all([import('../act-proof.js'), import('../smart-tools.js'), import('../db.js')]);
    const k = get(`SELECT public_key, attest_ok FROM device_keys WHERE device = :d AND active = 1 ORDER BY id DESC LIMIT 1`, { ':d': String(d) });
    const h = st.heldAct(d);
    const r = checkApproval({ device: String(d), qHash: String(req.body?.q_hash || ''), at: req.body?.at, sig: req.body?.sig, publicKey: k?.public_key, heldQ: h?.q });
    if (!r.ok) { console.log(`[act-proof] ${d}: approval refused: ${r.reason}`); return res.status(409).json({ ok: false, error: r.reason }); }
    st.markProved(d);
    console.log(`[act-proof] ${d}: Allow with fingerprint proven for ${h.name} (key attestation ${k.attest_ok ? 'passed' : 'not passed'})`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/challenge', (req, res) => {
  const d = deviceOf(req);
  if (!d) return res.status(400).json({ ok: false, error: 'no device' });
  res.json({ ok: true, challenge: newChallenge(d) });
});

router.post('/key', (req, res) => {
  try {
    const r = registerKey(deviceOf(req), { chain: req.body?.chain, strongbox: req.body?.strongbox === true });
    res.status(r.ok ? 200 : (r.code || 400)).json(r);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/key', (req, res) => {
  try { res.json({ ok: true, ...keyState(deviceOf(req)) }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/manifest', (req, res) => {
  try {
    const r = takeManifest(deviceOf(req), { body: req.body?.body, sig: req.body?.sig });
    res.status(r.ok ? 200 : (r.code || 400)).json(r);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/stats', (req, res) => {
  try {
    // The owner sees every device; a person their own.
    const mine = req.user?.person ? deviceOf(req) : (req.query.device ? String(req.query.device) : deviceOf(req));
    res.json({ ok: true, device: mine, ...proofStats(mine), all: req.user?.person ? undefined : proofStats(null) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// The owner's look at any device's key; a person's device is refused.
const notOwner = (req) => !!req.user?.person || req.user?.role !== 'owner';
router.get('/chain', (req, res) => {
  if (notOwner(req)) return res.status(403).json({ ok: false, error: 'owner only' });
  try { res.json({ ok: true, device: String(req.query.device || ''), ...chainInfo(String(req.query.device || '')) }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/retry', (req, res) => {
  if (notOwner(req)) return res.status(403).json({ ok: false, error: 'owner only' });
  try {
    const r = retryKey(String(req.query.device || req.body?.device || ''));
    res.status(r.ok ? 200 : (r.code || 400)).json(r);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

export default router;

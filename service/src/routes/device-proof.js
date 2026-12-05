// Device signing routes (device-proof.js, board 1245), mounted at /api/v1/device-proof by routes/api.js.
// The device is the one asking (the same rule as /query/stream: a person's device by its PAN Link
// key, the owner's by its device header), never a body field.
//   GET  /challenge  -> { challenge }            one time, 10 minutes, for making the key
//   POST /key        { chain, strongbox }        the key's certificate chain; the attestation check
//   GET  /key        -> { have, attest_ok, ... } what the hub has for this device
//   POST /manifest   { body, sig }               one signed minute
//   GET  /stats      -> counts                   for Settings and the dividend page

import { Router } from 'express';
import { newChallenge, registerKey, keyState, takeManifest, proofStats } from '../device-proof.js';

const router = Router();

function deviceOf(req) {
  const person = req.user?.person ? req.user : null;
  return person ? `person${person.id}-${String(req.panLinkDevice?.id || 'device')}`
    : (req.headers['x-device-id'] || req.headers['x-device-name'] || null);
}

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

export default router;

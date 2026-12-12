// Is the smart model (Claude, through the person's own sign in) connected on this computer?
// For PAN Setup's last step and for a settings screen. The rule is in ../smart-model.js.
//
// Mounted at /api/v1/setup/smart-model after the login check. Owner only. It reads the sign in
// state and nothing else: no account name, no key, no token ever passes through here.

import { scrubLevel, setScrubLevel } from '../scrub-level.js';
import { Router } from 'express';
import { checkSmartModel } from '../smart-model.js';
import { loginList, useFirst } from '../claude-logins.js';
import { smartModel, smartModelChoices, setSmartModel, smartModelAdds } from '../smart-model-pick.js';
import { startTest, testState } from '../smart-model-test.js';
import { smartMoreOn, setSmartMore, smartMoreAll, setSmartAll, smartSendMode, setSmartSend } from '../smart-more.js';
import { keepReadyState, setKeepReady, keep as keepSmartReady } from '../smart-ready.js';

const router = Router();

router.get('/', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  res.json(await checkSmartModel({ fresh: req.query.fresh !== undefined }));
});

// The picker (smart-model-pick.js): every smart model this hub can use, and the person's pick.
router.get('/choices', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const { openRouterConnected } = await import('../openrouter-connect.js');
    res.json({ ok: true, current: smartModel(), choices: await smartModelChoices(), test: testState(),
      // What could still be added, with what to do (board 1238): the list is not fixed.
      add: await smartModelAdds(),
      // "Use the smart model more" (smart-more.js): on for every device or not.
      more: smartMoreOn(''),
      // "Send everything to my smart model" (smart-more.js 'all'): photos and private lines too.
      all: smartMoreAll(''),
      // The one dropdown at the top of Privacy (board 1222): 'off', 'on', 'all' or 'bench'.
      send: smartSendMode(),
      // "Keep the smart model ready" (smart-ready.js): { on, claude, running, ready }.
      keepReady: keepReadyState(),
      // How much is taken out before a prompt leaves (scrub-level.js): full, names or off.
      scrub: scrubLevel(),
      // Connect OpenRouter (board 1127): open `start` in a browser on the hub computer.
      openrouter: { connected: openRouterConnected(), start: '/api/v1/setup/smart-model/openrouter/start' } });
  }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// The Claude sign-ins on the hub (claude-logins.js, board 1403): each one masked (tz…@gmail.com), the
// one in use, and any at its limit until when. PUT { id } puts one first: one tap on the owner's
// phone, never a spoken line (voice ID let a video through, Dec 12).
router.get('/logins', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try { res.json({ ok: true, logins: loginList() }); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
router.put('/logins', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const id = String(req.body?.id || '');
  if (!useFirst(id)) return res.status(400).json({ ok: false, error: 'this hub has no such sign-in' });
  console.log(`[PAN Settings] Claude sign-in order changed (from ${req.headers['x-device-name'] || req.ip})`);
  keepSmartReady();
  res.json({ ok: true, logins: loginList() });
});
// "Test it on this computer" (smart-model-test.js): the made-up twin bench with one choice, here.
router.post('/test', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const id = String(req.body?.id || '').trim();
    if (!(await smartModelChoices()).some((c) => c.id === id)) return res.status(400).json({ ok: false, error: 'this hub does not have that model' });
    const r = startTest(id);
    if (r.ok) console.log(`[PAN Settings] smart model test of ${id} started (from ${req.headers['x-device-name'] || req.ip})`);
    res.status(r.ok ? 200 : 409).json(r);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
router.get('/test', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  res.json({ ok: true, test: testState() });
});
// Add a model to the hub (model-pull.js, board 1238): Ollama's own pull, one at a time. The model
// then shows in Settings > ΠAN's lists by itself. GET says how far it is.
router.post('/hub-models/pull', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const { startPull } = await import('../model-pull.js');
  const r = startPull(req.body?.name);
  if (r.ok) console.log(`[PAN Settings] adding model ${r.name} (from ${req.headers['x-device-name'] || req.ip})`);
  res.status(r.ok ? 200 : 400).json(r);
});
router.get('/hub-models/pull', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const { pullState } = await import('../model-pull.js');
  res.json({ ok: true, pull: pullState() });
});
// Connect OpenRouter (openrouter-connect.js, board 1127): opened in a browser on the hub computer.
// /start sends the browser to openrouter.ai; OpenRouter sends it back to /callback with a code.
router.get('/openrouter/start', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const { startConnect } = await import('../openrouter-connect.js');
  // OpenRouter sends the browser back to localhost only: the port this page was opened on, else 7777.
  const host = String(req.headers.host || '');
  const port = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) ? (host.split(':')[1] || '80') : '7777';
  res.redirect(startConnect(`http://localhost:${port}`).url);
});
// Connect OpenRouter from the phone (Dec 6: the hub has no screen, so the connect above could not be
// done from the picker). The app listens on a port of its own on the phone (127.0.0.1) and asks for
// the sign in page with its way back there; OpenRouter sends the phone's browser back to the app with
// the code, and the app hands the code to /openrouter/finish. The key is made and kept here only.
router.get('/openrouter/start-phone', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const port = Number(req.query.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return res.status(400).json({ ok: false, error: 'bad port' });
  const { startConnect } = await import('../openrouter-connect.js');
  const { url, nonce } = startConnect(`http://localhost:${port}`);
  res.json({ ok: true, url, nonce });
});
router.post('/openrouter/finish', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const { finishConnect, OPENROUTER_DEFAULT } = await import('../openrouter-connect.js');
  const r = await finishConnect({ code: req.body?.code, nonce: req.body?.nonce });
  let picked = false;
  if (r.ok) {
    console.log('[PAN Settings] OpenRouter connected from the phone (key kept, not shown)');
    try { const { smartModelMissing } = await import('../smart-model-pick.js'); if (smartModelMissing()) picked = !!(await setSmartModel(OPENROUTER_DEFAULT)); } catch {}
  }
  res.status(r.ok ? 200 : 400).json({ ...r, picked });
});
router.get('/openrouter/callback', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  const { finishConnect, OPENROUTER_DEFAULT } = await import('../openrouter-connect.js');
  const r = await finishConnect({ code: req.query.code, nonce: req.query.nonce });
  let picked = false;
  if (r.ok) {
    console.log('[PAN Settings] OpenRouter connected (key kept, not shown)');
    // Connected from the smart model screen means he wants it: it becomes the pick unless one is already set.
    try { const { smartModelMissing } = await import('../smart-model-pick.js'); if (smartModelMissing()) picked = !!(await setSmartModel(OPENROUTER_DEFAULT)); } catch {}
  }
  const body = r.ok
    ? `<h2>OpenRouter is connected.</h2><p>${picked ? 'ΠAN will ask DeepSeek V4.1 Flash through OpenRouter for hard questions.' : 'You can pick an OpenRouter model on the smart model screen.'} You can close this page.</p>`
    : `<h2>OpenRouter is not connected.</h2><p>${r.error.replace(/[<>&]/g, '')}</p>`;
  res.status(r.ok ? 200 : 400).type('html').send(`<!doctype html><meta charset="utf-8"><title>ΠAN</title><body style="font-family:sans-serif;max-width:32em;margin:3em auto">${body}</body>`);
});
// "Use the smart model more" (smart-more.js): { on: true | false }.
router.put('/more', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const on = setSmartMore(req.body?.on === true);
    console.log(`[PAN Settings] smart_model_more -> ${on ? 'on' : 'off'} (from ${req.headers['x-device-name'] || req.ip})`);
    res.json({ ok: true, more: on });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// "Send everything to my smart model" (smart-more.js setSmartAll): { on: true | false }.
router.put('/all', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const on = setSmartAll(req.body?.on === true);
    console.log(`[PAN Settings] smart_model_more -> ${on ? 'all' : 'on'} (from ${req.headers['x-device-name'] || req.ip})`);
    res.json({ ok: true, all: on, more: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// The one dropdown at the top of Privacy (board 1222): { mode: 'off' | 'on' | 'all' }.
router.put('/send', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const mode = setSmartSend(req.body?.mode);
    if (!mode) return res.status(400).json({ ok: false, error: 'mode must be off, on or all' });
    console.log(`[PAN Settings] smart_model_more -> ${mode} (from ${req.headers['x-device-name'] || req.ip})`);
    res.json({ ok: true, send: mode, more: mode !== 'off', all: mode === 'all' });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// The scrub level (scrub-level.js), in the app's developer options.
router.put('/scrub', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const level = setScrubLevel(req.body?.level);
    console.log(`[PAN Settings] cloud_scrub -> ${level} (from ${req.headers['x-device-name'] || req.ip})`);
    res.json({ ok: true, scrub: level });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// "Keep the smart model ready" (smart-ready.js): the person's Claude program kept running.
router.put('/keep-ready', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const on = setKeepReady(req.body?.on === true);
    console.log(`[PAN Settings] smart_model_keep_ready -> ${on ? 'on' : 'off'} (from ${req.headers['x-device-name'] || req.ip})`);
    res.json({ ok: true, keepReady: keepReadyState() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
router.put('/', async (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const saved = await setSmartModel(req.body?.id);
    if (!saved) return res.status(400).json({ ok: false, error: 'this hub does not have that model' });
    console.log(`[PAN Settings] smart_model -> ${saved} (from ${req.headers['x-device-name'] || req.ip})`);
    setTimeout(() => { try { keepSmartReady(); } catch {} }, 0);   // the kept program follows the pick
    res.json({ ok: true, current: saved });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

export default router;

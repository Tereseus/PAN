// GET    /api/v1/jobs/running        -> { jobs: [{ id, title, where, detail, minutes, waiting, ... }] }
// POST   /api/v1/jobs/running        { id, title, where?, detail?, waits_for_talk?, ttl_ms? } -> { ok, job }
// DELETE /api/v1/jobs/running/:id    -> { ok }
// GET    /api/v1/jobs/running/load   -> { cpu, ram_used_gb, ram_total_gb, cores, top: [{ name, cpu, mb }] }
//                                        the hub's load now, for the home screen widget (hub-load.js, board 1231)
// Owner only (jobs-running.js). The app's Settings "Running now" card reads the list.
import { Router } from 'express';
import { runningJobs, jobStarted, jobEnded } from '../jobs-running.js';
import { voiceBusy } from '../hub-llm.js';
import { hubTestNow } from './model-setup.js';
import { testState } from '../smart-model-test.js';
import { hubLoad } from '../hub-load.js';

const router = Router();

function ownerOnly(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  next();
}

router.get('/', ownerOnly, (req, res) => {
  const talking = () => voiceBusy() || Date.now() - (globalThis.__panLastVoiceAt || 0) < 90_000;
  const list = runningJobs({ talking });
  // The two tests started from the app's cards keep their own state; shown here too.
  const now = Date.now();
  const hub = hubTestNow();
  if (hub?.running) list.push({ id: 'hub-test', title: 'Hub speed test', where: 'hub', detail: `${hub.done} of ${hub.of} lines`,
    waits_for_talk: true, waiting: !!hub.waiting, started_at: hub.at, minutes: Math.round((now - hub.at) / 60_000) });
  const smart = testState();
  if (smart && !smart.finished) {
    const at = Date.parse(smart.started) || now;
    list.push({ id: 'smart-test', title: 'Smart model test', where: 'hub', detail: `${smart.id}: ${smart.done} of ${smart.of} questions`,
      waits_for_talk: true, waiting: !!smart.waiting, started_at: at, minutes: Math.round((now - at) / 60_000) });
  }
  res.json({ jobs: list });
});

router.get('/load', ownerOnly, (req, res) => res.json(hubLoad()));

router.post('/', ownerOnly, (req, res) => {
  const b = req.body || {};
  const job = jobStarted({ id: b.id, title: b.title, where: b.where, detail: b.detail, waitsForTalk: !!b.waits_for_talk, ttlMs: b.ttl_ms ?? 3 * 3600_000 });
  if (!job) return res.status(400).json({ ok: false, error: 'id and title needed' });
  res.json({ ok: true, job });
});

router.delete('/:id', ownerOnly, (req, res) => res.json({ ok: jobEnded(req.params.id) }));

export default router;

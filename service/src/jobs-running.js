// What is running now (the owner, Dec 1: "should it be in the app somewhere that it shows you what's
// running?"). The app's Settings shows a "Running now" card from GET /api/v1/jobs/running.
//
// Jobs inside ΠAN add themselves (jobStarted / jobUpdate / jobEnded). Jobs outside it, a bench on
// the hub or a training run on a rented card, add themselves through POST /api/v1/jobs/running and
// end with DELETE; each carries a time limit (ttl_ms) so a job that died without saying so goes away.
// Memory only: after a restart only what is still running shows again.

const jobs = new Map();   // id -> job
const MAX_JOBS = 40;
const DEFAULT_TTL_MS = 3 * 3600_000;

const clean = (s, n) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

/**
 * A job starts, or says it is still running.
 * @param {{id: string, title: string, where?: string, detail?: string, waitsForTalk?: boolean, ttlMs?: number}} j
 */
export function jobStarted({ id, title, where = 'hub', detail = '', waitsForTalk = false, ttlMs = null }, now = Date.now()) {
  const key = clean(id, 64);
  if (!key || !clean(title, 80)) return null;
  const old = jobs.get(key);
  const job = {
    id: key, title: clean(title, 80), where: clean(where, 40) || 'hub', detail: clean(detail, 120),
    waits_for_talk: !!waitsForTalk, started_at: old?.started_at || now,
    expires_at: ttlMs ? now + Math.max(60_000, Math.min(Number(ttlMs) || DEFAULT_TTL_MS, 24 * 3600_000)) : (old?.expires_at || null),
  };
  jobs.set(key, job);
  if (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
  return job;
}

export function jobUpdate(id, detail) {
  const j = jobs.get(clean(id, 64));
  if (j) j.detail = clean(detail, 120);
}

export function jobEnded(id) {
  return jobs.delete(clean(id, 64));
}

/**
 * The jobs running now, oldest first. `talking()` says he is talking right now, so a job that
 * waits for him shows as waiting.
 */
export function runningJobs({ now = Date.now(), talking = () => false } = {}) {
  for (const [k, j] of jobs) if (j.expires_at && now > j.expires_at) jobs.delete(k);
  const busy = (() => { try { return !!talking(); } catch { return false; } })();
  return [...jobs.values()]
    .sort((a, b) => a.started_at - b.started_at)
    .map((j) => ({ ...j, minutes: Math.max(0, Math.round((now - j.started_at) / 60_000)), waiting: j.waits_for_talk && busy }));
}

/** Runs `fn` as a job: added before, gone after, even when it throws. */
export async function asJob(job, fn) {
  jobStarted(job);
  try { return await fn(); } finally { jobEnded(job.id); }
}

export function _resetJobs() { jobs.clear(); }

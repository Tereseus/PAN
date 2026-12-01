// The Running now list (jobs-running.js): jobs add and end themselves, outside ones expire.
// Usage: node service/src/__tests__/jobs-running.test.js
const assert = (await import('node:assert/strict')).default;
const { jobStarted, jobUpdate, jobEnded, runningJobs, asJob, _resetJobs } = await import('../jobs-running.js');

let failed = 0;
async function test(name, fn) { try { _resetJobs(); await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await test('start, update, end', () => {
  jobStarted({ id: 'bench', title: 'Voice benches', detail: 'starting' }, 1000);
  jobUpdate('bench', 'line 40 of 300');
  const [j] = runningJobs({ now: 1000 + 25 * 60_000 });
  assert.equal(j.detail, 'line 40 of 300');
  assert.equal(j.minutes, 25);
  assert.equal(jobEnded('bench'), true);
  assert.equal(runningJobs().length, 0);
});

await test('waiting only for a job that waits while he talks', () => {
  jobStarted({ id: 'a', title: 'Waits', waitsForTalk: true }, 0);
  jobStarted({ id: 'b', title: 'Keeps going' }, 0);
  const w = Object.fromEntries(runningJobs({ now: 1, talking: () => true }).map((j) => [j.id, j.waiting]));
  assert.deepEqual(w, { a: true, b: false });
});

await test('a job past its time limit goes', () => {
  jobStarted({ id: 'gone', title: 'Training', where: 'RunPod', ttlMs: 60_000 }, 0);
  assert.equal(runningJobs({ now: 30_000 }).length, 1);
  assert.equal(runningJobs({ now: 61_000 }).length, 0);
});

await test('no id or title: refused', () => {
  assert.equal(jobStarted({ id: '', title: 'x' }), null);
  assert.equal(jobStarted({ id: 'x', title: '' }), null);
});

await test('asJob ends the job even when it throws', async () => {
  await assert.rejects(asJob({ id: 'r', title: 'Report' }, async () => { assert.equal(runningJobs().length, 1); throw new Error('boom'); }));
  assert.equal(runningJobs().length, 0);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

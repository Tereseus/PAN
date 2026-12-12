// A computer whose Claude account is out of usage (board 1358): its threads' sends go to the thread
// that stands in for it, by themselves, until the reset the notice names. And a send that only reads
// is marked read only for the thread (board 1361). Made-up computers and threads.
// Runs standalone on a fresh database.  Usage: node service/src/__tests__/thread-relay-standin.test.js
import { mkdtempSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import assert from 'node:assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-relay-standin-'));
process.env.PAN_DEV = '1';
const { DB_PATH } = await import('../db.js');
// The stand-ins, per install, beside the database: "pan" stands in by "linux pan".
writeFileSync(join(dirname(DB_PATH), 'thread-standins.json'), JSON.stringify({ 'pan': 'Linux ΠΑΝ' }));
const tr = await import('../thread-relay.js');

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok', name); };
const HOUR = 3600_000;
const NOTICE = "You've hit your weekly limit · resets Dec 11, 1pm (America/New_York) · out of usage credits";
// The same notice with a time alone, so the flow below does not hang on today's date.
const SOON = "You've hit your weekly limit · resets 1pm (America/New_York) · out of usage credits";

await t('the out of usage notice, as an error and as a whole answer; a thread talking about limits is not it', () => {
  assert.equal(tr.outOfUsage(`the background send failed: ${NOTICE}`), true);
  assert.equal(tr.outOfUsage(NOTICE, { reply: true }), true);
  assert.equal(tr.outOfUsage('Claude AI usage limit reached|1765476000', { reply: true }), true);
  assert.equal(tr.outOfUsage('the relay never picked it up'), false);
  assert.equal(tr.outOfUsage('no answer after 45 minutes'), false);
  assert.equal(tr.outOfUsage(`Done. When a thread answers "${NOTICE}" the relay now moves it.`, { reply: true }), false);
  assert.equal(tr.outOfUsage(`${'The fix is in. '.repeat(30)}${NOTICE}`, { reply: true }), false);
  assert.equal(tr.outOfUsage('', { reply: true }), false);
});

await t('the reset time it names, in its own time zone', () => {
  const now = Date.UTC(2026, 11, 10, 14, 5);
  assert.equal(tr.resetAt(NOTICE, now), Date.UTC(2026, 11, 11, 18, 0));   // 1pm New York in December is 18:00 UTC
  assert.equal(tr.resetAt('resets 3pm (UTC)', now), Date.UTC(2026, 11, 10, 15, 0));
  assert.equal(tr.resetAt('resets 1pm (UTC)', now), Date.UTC(2026, 11, 11, 13, 0));   // a time alone: the next one
  assert.equal(tr.resetAt('resets 3:30pm (Europe/Helsinki)', now), Date.UTC(2026, 11, 10, 13, 30) + 24 * HOUR);
  assert.equal(tr.resetAt('resets Jan 2, 9am (UTC)', Date.UTC(2026, 11, 29)), Date.UTC(2027, 0, 2, 9, 0));   // said in late December
  assert.equal(tr.resetAt('Claude AI usage limit reached|1797000000', Date.UTC(2026, 11, 10)), 1797000000 * 1000);
  assert.equal(tr.resetAt('resets 9am (Not/AZone)', now), Date.UTC(2026, 11, 11, 9, 0));   // an unknown zone reads as UTC
  assert.equal(tr.resetAt('out of usage credits', now), null);
  assert.equal(tr.resetAt('resets Dec 30, 1pm (UTC)', now), null);   // further off than a week: not trusted
});

const threads = () => tr.listThreads();
await t('which thread stands in, by name as he says them; never one on the same computer or one that is out too', () => {
  tr.reportThreads('laptop-one', [
    { session_id: 'l1-pan', title: 'ΠΑΝ', cwd: null, last_activity: Date.now(), pinned: false },
    { session_id: 'l1-garden', title: 'Garden Planner', cwd: null, last_activity: Date.now() - 1, pinned: false },
  ]);
  tr.reportThreads('linux-two', [{ session_id: 'l2-pan', title: 'Linux ΠΑΝ', cwd: null, last_activity: Date.now() - 2, pinned: false }]);
  const pan = threads().find((x) => x.session_id === 'l1-pan');
  const garden = threads().find((x) => x.session_id === 'l1-garden');
  const map = { pan: 'Linux ΠΑΝ' };
  assert.equal(tr.standInOf(pan, threads(), map)?.session_id, 'l2-pan');
  assert.equal(tr.standInOf(garden, threads(), map), null);
  assert.equal(tr.standInOf(pan, threads(), map, (h) => h === 'linux-two'), null);
  assert.equal(tr.standInOf(pan, threads(), { pan: 'Garden Planner' }), null);   // same computer: same account
  // Not out: nothing changes.
  assert.equal(tr.standInNow(pan), null);
});

await t('a send that meets the notice: that computer is out, the same job goes to the stand-in, and later sends go there by themselves', async () => {
  const pan = threads().find((x) => x.session_id === 'l1-pan');
  const job = tr.enqueueJob({ thread: pan, text: 'why did the relay fail', source: 'api', read_only: true });
  assert.equal(job.host, 'laptop-one');
  const r = await tr.markFailed(job.id, `the background send failed: ${SOON}`);
  assert.ok(r.moved_to, JSON.stringify(r));
  const old = tr.getJob(job.id), moved = tr.getJob(r.moved_to);
  assert.equal(old.status, 'failed'); assert.equal(old.spoken, 1);
  assert.equal(tr.movedTo(old), moved.id);
  assert.equal(moved.host, 'linux-two'); assert.equal(moved.session_id, 'l2-pan');
  assert.equal(moved.text, 'why did the relay fail'); assert.equal(moved.stand_in_for, 'ΠΑΝ'); assert.equal(moved.read_only, 1);
  assert.equal(tr.hostOut('laptop-one'), true); assert.equal(tr.hostOut('linux-two'), false);
  const msg = tr.composeMessage(moved);
  assert.match(msg, /meant for the "ΠΑΝ" thread on another computer, whose Claude account is out of usage/);
  // What he hears about the first one, if asked: plain, no thread named.
  const said = tr.spokenOutcome(old);
  assert.match(said, /out of usage for now, so I passed it on/); assert.doesNotMatch(said, /thread|ΠΑΝ/);
  // The next send to it goes straight to the stand-in, a voice send too.
  const next = tr.enqueueJob({ thread: pan, text: 'and the hub logs', source: 'api' });
  assert.equal(next.host, 'linux-two'); assert.equal(next.stand_in_for, 'ΠΑΝ');
  const voice = tr.sendOnce({ thread: pan, text: 'one more thing about the board please', utterance: 'one more thing about the board please', source: 'phone', device_id: 'phone-x', kind: 'send' });
  assert.equal(voice.job.host, 'linux-two');
  // A status read needs that very thread: not moved.
  assert.equal(tr.enqueueJob({ thread: pan, text: 'What is this thread doing right now?', kind: 'status', source: 'api' }).host, 'laptop-one');
  // A thread with no stand-in still goes where it was sent.
  const garden = threads().find((x) => x.session_id === 'l1-garden');
  assert.equal(tr.enqueueJob({ thread: garden, text: 'water plan', source: 'api' }).host, 'laptop-one');
});

await t('a voice turn waiting for the answer gets the stand-in\'s answer', async () => {
  const pan = threads().find((x) => x.session_id === 'l1-pan');
  // Sent while the computer worked (so it is on that computer), and answered with the notice itself.
  const { run } = await import('../db.js');
  run(`UPDATE thread_relay_hosts SET out_until = NULL`);
  const job = tr.enqueueJob({ thread: pan, text: 'check the disk', source: 'api' });
  assert.equal(job.host, 'laptop-one');
  const waiting = tr.waitForOutcome(job.id, 5000);
  const r = await tr.postReply(job.id, SOON);
  assert.ok(r.moved_to);
  await tr.postReply(r.moved_to, 'The disk has 40 GB free.');
  const got = await waiting;
  assert.equal(got.id, r.moved_to); assert.equal(got.reply, 'The disk has 40 GB free.');
  // Asked after it moved: the wait follows it too.
  assert.equal((await tr.waitForOutcome(job.id, 100)).id, r.moved_to);
});

await t('a real answer from that computer means its account works again; a job with no stand-in fails as before', async () => {
  const { run } = await import('../db.js');
  const garden = threads().find((x) => x.session_id === 'l1-garden');
  const job = tr.enqueueJob({ thread: garden, text: 'water plan again', source: 'api' });
  const r = await tr.markFailed(job.id, `the background send failed: ${SOON}`);
  assert.equal(r.moved_to, undefined);
  assert.equal(tr.getJob(job.id).status, 'failed');
  assert.match(tr.getJob(job.id).error, /weekly limit/);
  assert.equal(tr.hostOut('laptop-one'), true);
  const ok = tr.enqueueJob({ thread: garden, text: 'and now?', source: 'api' });
  await tr.postReply(ok.id, 'Watering is set for 7 in the morning.');
  assert.equal(tr.hostOut('laptop-one'), false);
  // Back: sends go to the thread itself again.
  const pan = threads().find((x) => x.session_id === 'l1-pan');
  assert.equal(tr.enqueueJob({ thread: pan, text: 'hello again', source: 'api' }).host, 'laptop-one');
  // With no reset time in the notice, an hour.
  const until = tr.markOut('laptop-one', 'out of usage credits', 1000);
  assert.equal(until, 1000 + HOUR);
  run(`UPDATE thread_relay_hosts SET out_until = NULL`);
});

await t('a send that only reads is marked read only for the thread (board 1361); others are not', () => {
  const pan = threads().find((x) => x.session_id === 'l1-pan');
  const ro = tr.enqueueJob({ thread: pan, text: 'what is the hub doing', source: 'phone', read_only: true });
  assert.match(tr.composeMessage(ro), /read only ask, without their yes: look, check and report only\. Do not change, fix, send, install, restart or delete anything/);
  const plain = tr.enqueueJob({ thread: pan, text: 'fix the board', source: 'phone' });
  assert.doesNotMatch(tr.composeMessage(plain), /read only/);
  assert.doesNotMatch(tr.composeMessage(plain), /meant for the/);
});

console.log(`${passed} passed`);
process.exit(0);

// The relay guard (pan-client/thread-relay/guard-plan.js) and what the voice says from a computer's
// state (thread-relay.js sendAck, requeueJob). Dec 4: the laptop's Claude app crashed while the
// owner was driving and his messages failed with "the relay never picked it up".
// Runs standalone on a fresh database.  Usage: node service/src/__tests__/thread-relay-guard.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'node:assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-relay-guard-'));
process.env.PAN_DEV = '1';
const tr = await import('../thread-relay.js');
const g = await import('../../../pan-client/thread-relay/guard-plan.js');

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok', name); };
const MIN = 60_000;

await t('the guard does nothing while the wait loop runs or touched its lock lately', () => {
  assert.deepEqual(g.guardPlan({ waitPidAlive: true, lockAgeMs: 99 * MIN, appUp: true }), { relayUp: true, launchApp: false, takeOver: false });
  assert.equal(g.guardPlan({ waitPidAlive: false, lockAgeMs: 30_000, appUp: false }).takeOver, false);   // between two jobs
});

await t('gone a while: take over, and start the app only when it is closed, at most every 5 minutes', () => {
  const now = 100 * MIN;
  assert.deepEqual(g.guardPlan({ waitPidAlive: false, lockAgeMs: 3 * MIN, appUp: false, lastLaunchAt: 0, now }), { relayUp: false, launchApp: true, takeOver: true });
  assert.equal(g.guardPlan({ waitPidAlive: false, lockAgeMs: 3 * MIN, appUp: false, lastLaunchAt: now - 2 * MIN, now }).launchApp, false);
  assert.equal(g.guardPlan({ waitPidAlive: false, lockAgeMs: 3 * MIN, appUp: true, now }).launchApp, false);
  assert.equal(g.guardPlan({ waitPidAlive: false, lockAgeMs: 3 * MIN, appUp: null, now }).launchApp, false);   // cannot tell: never
});

await t('the app and the threads it has open, from process command lines', () => {
  const lines = [
    '"C:/Program Files/WindowsApps/Claude_1_x64__abc/app/Claude.exe" ',
    '"C:/Program Files/WindowsApps/Claude_1_x64__abc/app/Claude.exe" --type=renderer --user-data-dir=x',
    'C:/Users/u/AppData/Roaming/Claude/claude-code/2.1.330/h/claude.exe --output-format stream-json --resume=aaaa-1111',
  ];
  assert.equal(g.appRunning(lines), true);
  assert.equal(g.appRunning(lines.slice(1)), false);   // only helpers and a thread program left
  assert.equal(g.openInApp('aaaa-1111', lines), true);
  assert.equal(g.openInApp('bbbb-2222', lines), false);
  // the Linux app (the Mint)
  assert.equal(g.appRunning(['/usr/lib/claude-desktop/claude-desktop', '/usr/lib/claude-desktop/claude-desktop --type=zygote']), true);
  assert.equal(g.appRunning(['/usr/lib/claude-desktop/resources/chrome-native-host chrome-extension://x/', '/usr/bin/claude remote-control --name m']), false);
});

await t('a thread the app has open is held, then given up with a reason; a closed one is sent', () => {
  const now = 10 * MIN;
  assert.equal(g.sendPlan({ open: false, askedAt: now, now }), 'send');
  assert.equal(g.sendPlan({ open: true, askedAt: now - MIN, now }), 'hold');
  assert.equal(g.sendPlan({ open: true, askedAt: now - 6 * MIN, now }), 'give_up');
});

await t('the background send resumes the thread with its own model, effort and mode', () => {
  const a = g.headlessArgs({ cliSessionId: 'cc-1', model: 'claude-sonnet-5-5', effort: 'medium', permissionMode: 'auto' }, 'hi');
  assert.deepEqual(a, ['-p', 'hi', '--resume', 'cc-1', '--output-format', 'json', '--model', 'claude-sonnet-5-5', '--effort=medium', '--permission-mode', 'auto']);
  const b = g.headlessArgs({ cliSessionId: 'cc-1', effort: 'high', effortInherited: true, permissionMode: 'default' }, 'hi');
  assert.deepEqual(b, ['-p', 'hi', '--resume', 'cc-1', '--output-format', 'json']);   // 'default' is not a program mode
});

await t('what the voice says, from the computer state, in one voice (boards 1254, 1360)', () => {
  // Board 1360: only that it was passed on; never "I'm on it", never a guess at the outcome.
  assert.equal(tr.sendAck('Garden', { alive: true }), "I've passed it on.");
  assert.equal(tr.sendAck('Garden', { alive: true }, { convo: true }), "I've passed it on, with what we were just talking about.");
  assert.equal(tr.sendAck('Garden', { alive: true, background: true }), "I've passed it on. The app on that computer is closed, so it goes in the background.");
  assert.match(tr.sendAck('Garden', { alive: false, guard_alive: true }), /^I've passed it on\. The app on that computer is closed/);
  assert.equal(tr.sendAck('Garden', { alive: false, guard_alive: false }), "I've passed it on, but that computer looks off or asleep, so it waits until it's back.");
  assert.equal(tr.sendAck('Garden', undefined), "I've passed it on, but that computer looks off or asleep, so it waits until it's back.");
  assert.equal(tr.sendAck('Garden', { alive: true }, { status: true }), 'Checking.');
  // Board 1315: the guard says the app's relay is down: nothing about it being under way, and (1360)
  // no guess that it may not get through either; the guard often sends it in the background.
  const down = { alive: true, background: true, guard_alive: true, guard: { relay_up: false, app_up: true } };
  assert.equal(tr.relayDown(down), true);
  assert.equal(tr.sendAck('Garden', down), "I've passed it on.");
  assert.equal(tr.sendAck('Garden', down, { status: true }), 'Checking.');
  for (const r of [down, { alive: true }, { alive: true, background: true }, { alive: false, guard_alive: true }, undefined]) {
    for (const s of [tr.sendAck('Garden', r), tr.sendAck('Garden', r, { convo: true }), tr.sendAck('Garden', r, { status: true })]) {
      assert.doesNotMatch(s, /\bon it\b|get through|I'll try|either way/i, s);
    }
  }
  assert.equal(tr.relayDown({ alive: true, guard_alive: true, guard: { relay_up: true } }), false);
  assert.equal(tr.relayDown({ alive: true, guard_alive: false, guard: { relay_up: false } }), false);
});

await t('a thread answer is said in ΠAN\'s own first person, never as a quote from a thread', () => {
  const now = 100 * MIN;
  const job = { title: 'Garden Planner', status: 'replied', kind: 'send', reply: 'The **seed order** is ready.' };
  assert.equal(tr.spokenOutcome(job), 'The seed order is ready.');
  assert.equal(tr.spokenOutcome({ ...job, kind: 'status', reply: 'It is idle.' }), 'It is idle.');
  assert.equal(tr.spokenOutcome({ ...job, reply: '' }), 'Done.');
  assert.equal(tr.spokenOutcome({ ...job, status: 'failed', error: 'no answer after 45 minutes' }), "I couldn't get that done: no answer after 45 minutes.");
  assert.equal(tr.waitingSpeech({ ...job, status: 'claimed', claimed_at: now - 3 * MIN }, now), "I'm still working on it, I started 3 minutes ago. I'll tell you when it's done.");
  assert.match(tr.waitingSpeech({ ...job, status: 'queued', created_at: now - 2 * MIN }, now), /^Not yet\. I haven't been able to start on it in 2 minutes/);
  for (const s of [tr.spokenOutcome(job), tr.waitingSpeech({ ...job, status: 'claimed', claimed_at: now }, now), tr.sendAck('Garden', { alive: true }), tr.toSpeech('word '.repeat(200))]) {
    assert.doesNotMatch(s, /thread|Garden|says:/i, s);
  }
});

await t('the guard heartbeat and its polls show in relayStatus; a held job goes back to the queue', async () => {
  tr.ensureThreadRelaySchema();
  tr.guardHeartbeat('box', { relay_up: false, app_up: false });
  let r = tr.relayStatus().find(x => x.host === 'box');
  assert.equal(r.alive, false); assert.equal(r.guard_alive, true); assert.equal(r.guard.app_up, false);
  tr.reportThreads('box', [{ session_id: 'local_1', title: 'Garden Planner', cwd: null, last_activity: Date.now(), pinned: false }]);
  const job = tr.enqueueJob({ thread: { host: 'box', session_id: 'local_1', title: 'Garden Planner' }, text: 'hello' });
  const got = await tr.claimNext('box', 1000, { via: 'guard', app_up: false });
  assert.equal(got.id, job.id);
  r = tr.relayStatus().find(x => x.host === 'box');
  assert.equal(r.alive, true); assert.equal(r.background, true);
  const back = tr.requeueJob(job.id, 30_000);
  assert.equal(back.status, 'queued');
  assert.equal(await tr.claimNext('box', 1000), null);   // held for 30 s
  tr.relayHeartbeat('box', { polling: true });
  assert.equal(tr.relayStatus().find(x => x.host === 'box').background, false);   // the relay is back
});

await t('"Send to Panthread": a glued thread name is split, and "send to X" alone sends what he just said', () => {
  tr.reportThreads('home', ['ΠΑΝ', 'Garden Planner'].map((title, i) => ({ session_id: 'local_h' + i, title, cwd: null, last_activity: Date.now() - i, pinned: false })));
  tr.relayHeartbeat('home', {});
  assert.equal(tr.unglue('Send to Panthread', [{ title: 'ΠΑΝ' }]), 'Send to Pan thread');
  assert.equal(tr.unglue('rethread the needle', [{ title: 'ΠΑΝ' }]), 'rethread the needle');   // not a name word
  const a = tr.parseThreadCommand('Send to Panthread', { peek: true });
  assert.equal(a.kind, 'send'); assert.equal(a.thread.title, 'ΠΑΝ'); assert.equal(a.text, 'Everything I just said.');
  const b = tr.parseThreadCommand('Just send it to Panthread. Notify the Panthread to read the logs', { peek: true });
  assert.equal(b.kind, 'send'); assert.equal(b.thread.title, 'ΠΑΝ');
  assert.equal(tr.parseThreadCommand('tell the garden planner thread', { peek: true }).kind, 'empty');   // "tell" still asks what
});

await t('sessions that take messages on their sockets: the guard delivers even while the relay thread runs (1357)', () => {
  assert.equal(g.guardPlan({ waitPidAlive: true, lockAgeMs: 0, appUp: true, socket: true }).takeOver, true);
  assert.equal(g.guardPlan({ waitPidAlive: true, lockAgeMs: 0, appUp: true, socket: true }).relayUp, true);
  const reg = [
    { pid: 11, sessionId: 'cli-a', hostSessionId: 'local_a', messagingSocketPath: '/run/a.sock', peerToken: 'x' },
    { pid: 12, sessionId: 'cli-b', hostSessionId: 'local_b', messagingSocketPath: '/run/b.sock', peerToken: 'y' },
    { pid: 13, sessionId: 'cli-c', hostSessionId: 'local_c', messagingSocketPath: '/run/c.sock' },   // no key: not reachable
  ];
  assert.equal(g.liveSession({ cliSessionId: 'cli-b' }, reg)?.pid, 12);
  assert.equal(g.liveSession({ hostSessionId: 'local_a' }, reg)?.pid, 11);   // the app's id when the meta has no cli id
  assert.equal(g.liveSession({ cliSessionId: 'cli-c' }, reg), null);
  assert.equal(g.liveSession({ cliSessionId: 'cli-a' }, reg, (pid) => pid !== 11), null);   // its process is gone
  assert.equal(g.liveSession({}, reg), null);
});

console.log(`${passed} passed`);
process.exit(0);

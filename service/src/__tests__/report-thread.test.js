// His reports go to the ΠAN thread by themselves (report-thread.js, board 1270). Every line here is
// made up; the thread is a made-up registry entry in a scratch database, nothing is delivered.
// Usage: node service/src/__tests__/report-thread.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-reportthread-'));
delete process.env.PAN_DEV;

const { run, get } = await import('../db.js');
const rt = await import('../report-thread.js');
const { addReport, updateReport, getReport } = await import('../fault-reports.js');
const relay = await import('../thread-relay.js');

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log('ok', name); };
const T0 = rt.SINCE + 3_600_000;
const row = (o) => ({ id: 1, kind: 'complaint', first_at: T0, last_at: T0, sent_at: null, diagnosis: null, his_words: 'the screen shows nothing', turns: '[]', ...o });

await t('ready: a new complaint waits for its diagnosis, then goes', () => {
  assert.deepEqual(rt.readyReports([row()], T0 + 30_000), []);                          // still settling
  assert.deepEqual(rt.readyReports([row()], T0 + 90_000), []);                          // no diagnosis yet
  assert.equal(rt.readyReports([row({ diagnosis: 'What went wrong: ...' })], T0 + 90_000).length, 1);
  assert.equal(rt.readyReports([row()], T0 + rt.DIAG_WAIT_MS).length, 1);               // waited long enough
});

await t('ready: never a sent one, a fault, or one from before SINCE', () => {
  const now = T0 + rt.DIAG_WAIT_MS;
  assert.deepEqual(rt.readyReports([row({ sent_at: T0 })], now), []);
  assert.deepEqual(rt.readyReports([row({ kind: 'fault' })], now), []);
  assert.deepEqual(rt.readyReports([row({ first_at: rt.SINCE - 1, last_at: rt.SINCE - 1 })], now), []);
  assert.equal(rt.readyReports([row({ kind: 'his_report' }), row({ id: 2, kind: 'app' })], now).length, 2);
});

await t('ready: oldest first, at most MAX_PER_MESSAGE', () => {
  const rows = Array.from({ length: 9 }, (_, i) => row({ id: 9 - i, first_at: T0 + (9 - i), last_at: T0 }));
  const r = rt.readyReports(rows, T0 + rt.DIAG_WAIT_MS);
  assert.equal(r.length, rt.MAX_PER_MESSAGE);
  assert.deepEqual(r.map((x) => x.id), [1, 2, 3, 4, 5, 6]);
});

await t('message: his words, the turns and the diagnosis', () => {
  const m = rt.reportMessage([row({ id: 41, times: 2, device: 'test-car', diagnosis: 'Likely cause: the screen is not told.',
    turns: JSON.stringify([{ at: T0 - 5000, he_said: 'how is the weather', pan_said: 'Sunny all day.', path: 'world', total_ms: 2400 }]) })]);
  assert.match(m, /Report #41/);
  assert.match(m, /the screen shows nothing/);
  assert.match(m, /He: how is the weather/);
  assert.match(m, /ΠAN: Sunny all day\./);
  assert.match(m, /path world, 2\.4 s/);
  assert.match(m, /Likely cause: the screen is not told\./);
  assert.match(m, /\(2 lines\)/);
});

await t('sendDue: one message for all that is ready, then nothing for SEND_EVERY_MS', async () => {
  rt._reset();
  relay.reportThreads('test-host', [{ session_id: 'local_test', title: 'ΠΑΝ', cwd: 'C:/x', last_activity: T0, pinned: 1 }]);
  const sent = [];
  const send = async (thread, text) => { sent.push({ thread, text }); return { id: 'tr_test' }; };
  const rows = [row({ id: 7, diagnosis: 'x' }), row({ id: 8, diagnosis: 'y' })];
  const now = T0 + 120_000;
  assert.deepEqual(await rt.sendDue({ now, send, rows }), [7, 8]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].thread.session_id, 'local_test');
  assert.deepEqual(await rt.sendDue({ now: now + 60_000, send, rows: [row({ id: 9, diagnosis: 'z' })] }), []);
  assert.deepEqual(await rt.sendDue({ now: now + rt.SEND_EVERY_MS, send, rows: [row({ id: 9, diagnosis: 'z' })] }), [9]);
});

await t('sendDue: from the database, queued as a report job, sent_at set', async () => {
  rt._reset();
  const now = Date.now();
  const id = addReport({ kind: 'complaint', words: 'your answers never show up in the chat', turns: [], device: 'test-car', now: now - rt.DIAG_WAIT_MS });
  updateReport(id, { diagnosis: 'What went wrong: the chat was not told.' });
  const ids = await rt.sendDue({ now });
  assert.ok(ids.includes(id));
  assert.ok(getReport(id).sent_at);
  const job = get(`SELECT * FROM thread_relay_jobs WHERE source = 'report' ORDER BY created_at DESC LIMIT 1`);
  assert.equal(job.session_id, 'local_test');
  assert.match(job.text, /your answers never show up in the chat/);
  const msg = relay.composeMessage(relay.getJob(job.id));
  assert.match(msg, /^\[PAN report · req tr_/);
  assert.doesNotMatch(msg, /read aloud/);
});

await t('sendDue: off by setting, and never on the dev hub', async () => {
  rt._reset();
  const rows = [row({ id: 11, diagnosis: 'x' })];
  const send = async () => ({ id: 'tr_x' });
  run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('reports_to_thread', 'off')`);
  assert.deepEqual(await rt.sendDue({ now: T0 + 120_000, send, rows }), []);
  run(`DELETE FROM settings WHERE key = 'reports_to_thread'`);
  process.env.PAN_DEV = '1';
  assert.deepEqual(await rt.sendDue({ now: T0 + 120_000, send, rows }), []);
  delete process.env.PAN_DEV;
});

console.log(`\n${pass} passed`);
process.exit(0);

// Session recaps read in chunks with the event loop free between them, and put off while
// the disk is busy (session-summary.js, task 1157: a 72 s recap read during a backfill).
// Every row here is made up.
// Usage: node service/src/__tests__/session-summary.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-recap-'));
process.env.PAN_DEV = '1';

const { run, get } = await import('../db.js');
const { buildSessionSummary, getSessionRecapText } = await import('../session-summary.js');

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

const quiet = () => false;
const addSession = (id) => run(`INSERT INTO sessions (id, cwd) VALUES (:id, '')`, { ':id': id });
const tool = (sid, tool_name, tool_input) => run(
  `INSERT INTO events (session_id, event_type, data) VALUES (:sid, 'PreToolUse', :d)`,
  { ':sid': sid, ':d': JSON.stringify({ tool_name, tool_input }) }
);

// Session A: an old TodoWrite, 30 edits over 25 files, a newer TodoWrite, then 200 other
// tool calls, with another session's calls in between.
addSession('sess-a');
addSession('sess-other');
tool('sess-a', 'TodoWrite', { todos: [{ content: 'old item', status: 'completed' }] });
for (let i = 0; i < 30; i++) {
  tool('sess-a', 'Edit', { file_path: `/work/file${i % 25}.js` });
  tool('sess-other', 'Edit', { file_path: `/elsewhere/x${i}.js` });
}
tool('sess-a', 'TodoWrite', { todos: [
  { content: 'write the chunked walk', status: 'completed' },
  { content: 'ship it', status: 'pending' },
] });
for (let i = 0; i < 200; i++) tool('sess-a', i % 2 ? 'Bash' : 'Read', { command: 'ls', file_path: '/not/an/edit' });

await t('the recap holds the last todo snapshot and the 20 newest files', async () => {
  const r = await buildSessionSummary('sess-a', null, 'org_personal', { busy: quiet, chunk: 10 });
  assert.deepEqual(r.completed_todos, ['write the chunked walk']);
  assert.equal(r.files_touched.length, 20);
  // Newest first: the last edit was file4 (29 % 25), and no file from the other session.
  assert.equal(r.files_touched[0], '/work/file4.js');
  assert.ok(r.files_touched.every(f => f.startsWith('/work/')), r.files_touched.join(','));
  assert.ok(get(`SELECT 1 AS x FROM session_summaries WHERE session_id = 'sess-a'`), 'row written');
  assert.match(getSessionRecapText('sess-a'), /Completed: .write the chunked walk/);
});

await t('the event loop runs between chunks', async () => {
  // Session B: 3 files, no TodoWrite, so the walk reads the whole session.
  addSession('sess-b');
  for (let i = 0; i < 120; i++) tool('sess-b', 'Edit', { file_path: `/work/b${i % 3}.js` });
  let ticks = 0, done = false;
  const tick = () => { ticks++; if (!done) setImmediate(tick); };
  setImmediate(tick);
  const r = await buildSessionSummary('sess-b', null, 'org_personal', { busy: quiet, chunk: 10 });
  done = true;
  assert.equal(r.files_touched.length, 3);
  assert.deepEqual(r.completed_todos, []);
  // 120 rows in chunks of 10 is 12 queries with a turn after each but the last.
  assert.ok(ticks >= 10, `only ${ticks} turns of the loop during the walk`);
});

await t('a busy disk is waited out, then the recap is built', async () => {
  let checks = 0;
  const busy = () => ++checks <= 3;
  const r = await buildSessionSummary('sess-b', null, 'org_personal', { busy, waitMs: 5000, pollMs: 5 });
  assert.ok(r, 'built after the wait');
  assert.ok(checks >= 4, `checked ${checks} times`);
});

await t('a disk busy past the wait still gets a build', async () => {
  const t0 = Date.now();
  const r = await buildSessionSummary('sess-b', null, 'org_personal', { busy: () => true, waitMs: 30, pollMs: 5 });
  assert.ok(r, 'went ahead');
  assert.ok(Date.now() - t0 < 2000);
});

await t('a second build for the same session while one is in flight is skipped', async () => {
  let checks = 0;
  const busy = () => ++checks <= 4;
  const first = buildSessionSummary('sess-b', null, 'org_personal', { busy, waitMs: 5000, pollMs: 5 });
  const second = await buildSessionSummary('sess-b', null, 'org_personal', { busy: quiet });
  assert.equal(second, null);
  assert.ok(await first, 'the first one finishes');
  // And once it is done, the next one runs.
  assert.ok(await buildSessionSummary('sess-b', null, 'org_personal', { busy: quiet }));
});

await t('a chunk slower than the limit puts the recap off and keeps the old row', async () => {
  addSession('sess-c');
  for (let i = 0; i < 40; i++) tool('sess-c', 'Edit', { file_path: `/work/c${i % 2}.js` });
  // slowMs -1: every chunk counts as slow.
  const r = await buildSessionSummary('sess-c', null, 'org_personal', { busy: quiet, chunk: 10, slowMs: -1 });
  assert.equal(r, null);
  assert.ok(!get(`SELECT 1 AS x FROM session_summaries WHERE session_id = 'sess-c'`), 'no row written');
});

await t('a session with no tool calls gets an empty recap', async () => {
  addSession('sess-d');
  const r = await buildSessionSummary('sess-d', null, 'org_personal', { busy: quiet });
  assert.deepEqual(r.files_touched, []);
  assert.equal(getSessionRecapText('sess-d'), 'No notable activity recorded.');
});

console.log(`${n} passed`);
process.exit(0);

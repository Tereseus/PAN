// The voice path keeps notes and reports itself (router.js routeStream -> his-reports.js voiceSave),
// and the voice backup chain only names models the hub has (llm-fallback.js presentChain, Nov 28).
// Made up lines only; no model is called (the chain points at a model that does not exist).
// Usage: node service/src/__tests__/voice-saves.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-voicesaves-'));
process.env.PAN_DEV = '1';

const { run, all } = await import('../db.js');
const setting = (k, v) => run(`INSERT INTO settings (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = :v`, { ':k': k, ':v': JSON.stringify(v) });
setting('ai_fallback_chain_voice', ['ollama:pan-test-none']);
const hr = await import('../his-reports.js');
hr._setAsk(async () => 'What went wrong: test.');
const { routeStream } = await import('../router.js');
const fb = await import('../llm-fallback.js');
const { faultReports } = await import('../fault-reports.js');

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

async function turn(text, ctx = {}) {
  const events = [];
  for await (const ev of routeStream(text, { source: 'phone', device_id: 'test-phone', org_id: 'org_personal', ...ctx })) events.push(ev);
  return { said: events.filter((e) => e.type === 'chunk').map((e) => e.text).join(''), done: events.find((e) => e.type === 'done')?.result };
}

await t('"make a note that" is kept by code and said back, before any model', async () => {
  const r = await turn('Hey Pan, make a note that the spare tyre is flat');
  assert.equal(r.said, 'Noted: The spare tyre is flat.');
  assert.equal(r.done.saved, 'note');
  assert.equal(all("SELECT content FROM memory_items WHERE item_type = 'note' ORDER BY id DESC LIMIT 1")[0].content, 'the spare tyre is flat');
});

await t('"send report that" files his report', async () => {
  const r = await turn('Hey Pan, send report that pan is slow');
  assert.equal(r.said, 'Saved a report: Pan is slow.');
  assert.ok(faultReports().some((x) => x.kind === 'his_report' && x.his_words === 'pan is slow'));
});

await t('not his voice: nothing is kept', async () => {
  const before = all("SELECT COUNT(*) AS c FROM memory_items")[0].c;
  await turn('make a note that the door code is new', { wearer: false });
  assert.equal(all("SELECT COUNT(*) AS c FROM memory_items")[0].c, before);
});

await t('voice ID says someone else: no note (board 1102)', async () => {
  const before = all("SELECT COUNT(*) AS c FROM memory_items")[0].c;
  const r = await turn('Hey Pan, make a note that the alarm code is 1234', { voice_his: false, signal: AbortSignal.timeout(4000) }).catch(() => ({}));
  assert.notEqual(r.done?.saved, 'note');
  assert.equal(all("SELECT COUNT(*) AS c FROM memory_items")[0].c, before);
});

await t('a chain of models the hub does not have falls back to the voice picks', () => {
  const r = fb.presentChain(['ollama:gemma4:e2b'], ['pan-phi-r1:latest', 'syrinx-r24:latest'], ['ollama:pan-phi-r1:latest', 'reader:syrinx-r24']);
  assert.deepEqual(r.dropped, ['ollama:gemma4:e2b']);
  assert.deepEqual(r.chain, ['ollama:pan-phi-r1:latest', 'ollama:syrinx-r24']);
  // Present, pinned to another machine, or a cloud entry: left alone.
  assert.deepEqual(fb.presentChain(['ollama:pan-phi-r1'], ['pan-phi-r1:latest'], []).chain, ['ollama:pan-phi-r1']);
  assert.deepEqual(fb.presentChain(['ollama:big:9b'], [], [], { 'big:9b': 'http://box:11434' }).dropped, []);
  assert.deepEqual(fb.presentChain(['gemini:x', 'ollama:gone'], ['other'], ['ollama:other']).chain, ['gemini:x', 'ollama:other']);
});

await t('readChain uses the hub\'s tags once read', () => {
  setting('voice_world_model', 'ollama:test-world:latest');
  fb._setOllamaTags(['test-world:latest']);
  assert.deepEqual(fb.readChain('voice'), ['ollama:test-world:latest']);
  fb._setOllamaTags(['pan-test-none:latest']);
  assert.deepEqual(fb.readChain('voice'), ['ollama:pan-test-none']);
});

await t('a failed chain is reported in plain words', () => {
  assert.equal(fb.failureWords([{ model: 'ollama:gemma4:e2b', reason: 'timeout', ms: 75_012 }]).what, 'The backup voice model (gemma4:e2b) timed out after 75 s');
  assert.equal(fb.failureWords([{ model: 'ollama:gone', reason: 'model-unknown', ms: 40 }]).what, 'The backup voice model (gone) is not on this computer');
  const many = fb.failureWords([{ model: 'gemini:x', reason: 'rate-limit' }, { model: 'ollama:y', reason: 'timeout', ms: 9000 }]);
  assert.equal(many.what, 'All 2 backup voice models failed');
  assert.equal(many.detail, 'gemini:x was rate limited; y timed out after 9 s');
});

await new Promise((r) => setTimeout(r, 1700));
console.log(`${n} passed`);
process.exit(0);

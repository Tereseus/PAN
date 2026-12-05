// Data Dividend (dividend.js, routes/dividend.js): a buyer question in, who may add one, the run on
// a stand-in for the hub's model, his review, the scrub, the send, and the 99/1 ledger as numbers.
// Runs standalone on a fresh database, no PAN server, no Ollama and no outside service: the "buyer"
// is a stand-in on 127.0.0.1 inside this test. Made-up lines and buyers only.
// Usage: node service/src/__tests__/dividend.test.js

import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import http from 'http';
import express from 'express';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-dividend-'));
process.env.PAN_DEV = '1';

const { run, logEvent } = await import('../db.js');
const d = await import('../dividend.js');
const { default: dividendRouter } = await import('../routes/dividend.js');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}: ${err.message}`); }
}
function ok(cond, what) { if (!cond) throw new Error(what); }
const J = (v) => JSON.stringify(v);
const set = (k, v) => run("INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)", { ':k': k, ':v': v });

// Made-up memory: his spoken turns, one bench turn, one off topic, one sensitive.
// Each spoken line carries the phone's own turn key, as /query/stream keeps it (device-proof.js).
let turnNo = 0;
const say = (text, extra = {}) => logEvent('s1', 'RouterCommand', { text, result: 'ok', device_id: 'phone-test', context: { device_id: extra.device_id || 'phone-test', turn_key: `t${++turnNo}` }, ...extra });
say('I keep thinking an electric car with a roof that comes off would be fun');
say('my car is an old petrol hatchback and I want something with four wheel drive');
say('the car I liked most could switch between an SUV and a small truck');
// The phone signed the first two car lines (board 1245); the third it never signed. A buyer's
// question reads only signed lines; his own test questions read all three.
{
  const { readFileSync } = await import('fs');
  const crypto = await import('crypto');
  const proof = await import('../device-proof.js');
  const F = JSON.parse(readFileSync(new URL('./fixtures/attestation/chains.json', import.meta.url), 'utf8'));
  const root = new crypto.X509Certificate(F.root).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const NOW = Date.parse('2027-01-01T00:00:00Z');
  proof._setChallengeForTests('phone-test', Buffer.from(F.challenge, 'base64'), NOW);
  const k = proof.registerKey('phone-test', { chain: F.chains.good, strongbox: true }, { now: NOW, revoked: new Set(), roots: [root] });
  if (!k.attest_ok) throw new Error('fixture key did not pass: ' + JSON.stringify(k));
  const body = ['pan-manifest-1', 'device phone-test', `minute ${Math.floor(NOW / 60_000)}`, 'prev -',
    `item turn ${proof.itemHash('turn', 't1', 'I keep thinking an electric car with a roof that comes off would be fun')}`,
    `item turn ${proof.itemHash('turn', 't2', 'my car is an old petrol hatchback and I want something with four wheel drive')}`].join('\n');
  const sig = crypto.sign('sha256', Buffer.from(body, 'utf8'), crypto.createPrivateKey(F.phoneKey)).toString('base64url');
  const m = proof.takeManifest('phone-test', { body, sig }, { now: NOW });
  if (!m.verified) throw new Error('fixture manifest did not verify: ' + JSON.stringify(m));
}
say('this is a bench line about a car', { device_id: 'phone-bench' });
say('remind me to water the plants');
logEvent('s1', 'RouterCommand', { text: 'a sensitive car line', device_id: 'phone-test' }, null, 'org_personal', { sensitivity: 2 });
set('voice_world_model', 'ollama:test-model');

// A stand-in for the hub's model: records what it was asked, never calls anything.
const asked = [];
const fakeAsk = async (model, prompt) => { asked.push({ model, prompt }); return 'They want an electric four wheel drive car with a removable roof that can be an SUV or a truck.'; };

const Q = { question: 'What does this person want in their next car?', pay: 0.5, reads: ['car', 'cars'], days: 90, buyer: 'Example Motors' };

console.log('data dividend');

await test('off by default: no question is taken', async () => {
  ok(d.dividendOn() === false, 'on by default');
  const r = d.addQuestion(Q, { source: 'owner_test' });
  ok(!r.ok && r.error === 'dividend_off' && r.code === 409, J(r));
});

await test('99/1 split as numbers, the person never short', async () => {
  ok(J(d.split(500000)) === J({ amount: 500000, his: 495000, project: 5000 }), J(d.split(500000)));
  const s = d.split(10001);
  ok(s.his + s.project === 10001 && s.project === 100, J(s));
});

await test('a test question from the owner is marked test and knows exactly which lines it would read', async () => {
  d.setDividendOn(true);
  const r = d.addQuestion(Q, { source: 'owner_test' });
  ok(r.ok && r.test === true && r.lines === 3, J(r));
  const q = d.dividendQuestion(r.id);
  ok(q.step === 'waiting_run' && q.buyer === 'Example Motors (test)' && q.pay === 0.5, J(q));
  ok(q.data_used_is === 'would_read' && q.data_used.length === 3, J(q.data_used));
  ok(!q.data_used.some((l) => /bench|plants|sensitive/.test(l.text)), 'read a bench, off topic or sensitive line');
  ok(q.his_share === 0.495 && q.project_share === 0.005, J(q));
  ok(q.signed_lines === 2, `signed lines ${q.signed_lines}`);
});

await test('a buyer question reads only the lines his phone signed (board 1245)', async () => {
  const r = d.addQuestion({ ...Q, expires_at: Date.now() + 86400000 }, { source: 'buyer', buyer_id: 'b1', name: 'Example Motors' });
  ok(r.ok && r.test === false && r.lines === 2, J(r));
  const q = d.dividendQuestion(r.id);
  ok(!q.data_used.some((l) => /SUV/.test(l.text)), 'read the line the phone never signed');
  ok(q.signed_lines === 2, `signed lines ${q.signed_lines}`);
});

await test('bad questions are refused', async () => {
  ok(d.addQuestion({ ...Q, pay: 0 }, { source: 'owner_test' }).code === 400, 'pay 0');
  ok(d.addQuestion({ ...Q, reads: [] }, { source: 'owner_test' }).code === 400, 'no reads');
  ok(d.addQuestion({ ...Q, reads: ['car"; DROP'] }, { source: 'owner_test' }).code === 400, 'odd word');
  ok(d.addQuestion({ ...Q, question: 'short' }, { source: 'owner_test' }).code === 400, 'short question');
  ok(d.addQuestion({ ...Q, expires_at: Date.now() - 1000 }, { source: 'owner_test' }).code === 400, 'expired');
  // A buyer must say when the offer ends.
  ok(d.addQuestion(Q, { source: 'buyer', buyer_id: 'b1', name: 'B' }).code === 400, 'buyer without expiry');
});

await test('the run uses only the hub model and only the shown lines; nothing is sent', async () => {
  const id = d.addQuestion(Q, { source: 'owner_test' }).id;
  ok((await d.sendQuestion(id)).code === 409, 'sent before the run');
  asked.length = 0;
  const r = await d.runQuestion(id, { ask: fakeAsk });
  ok(r.ok && r.step === 'waiting_send', J(r));
  ok(asked.length === 1 && asked[0].model === 'ollama:test-model', J(asked.map((a) => a.model)));
  ok(/electric car with a roof/.test(asked[0].prompt) && !/plants|bench line|sensitive/.test(asked[0].prompt), 'prompt held other lines');
  const q = d.dividendQuestion(id);
  ok(q.data_used_is === 'read' && q.data_used.length === 3 && q.model === 'ollama:test-model', J(q));
  ok(JSON.parse(q.answer_json).answer === q.answer && Object.keys(JSON.parse(q.answer_json)).join() === 'question_ref,answer', q.answer_json);
  ok((await d.runQuestion(id, { ask: fakeAsk })).code === 409, 'ran twice');
});

await test('no local model: it does not run, and says why', async () => {
  set('voice_world_model', 'cerebras:some-cloud-model');
  const id = d.addQuestion(Q, { source: 'owner_test' }).id;
  let called = false;
  const r = await d.runQuestion(id, { ask: async () => { called = true; return 'x'; } });
  ok(!r.ok && r.error === 'no_local_model' && !called, J(r));
  ok(d.dividendQuestion(id).step === 'waiting_run', 'step moved');
  set('voice_world_model', 'ollama:test-model');
});

await test('edit, then the scrub sends a changed answer back to him before anything is ready', async () => {
  set('display_name', 'Pat Example');
  const id = d.addQuestion(Q, { source: 'owner_test' }).id;
  await d.runQuestion(id, { ask: fakeAsk });
  const e = d.editAnswer(id, 'Pat wants an electric truck; call 555-123-4567 or mail pat@example.com, card 4111 1111 1111 1111.');
  ok(e.ok, J(e));
  const s1 = await d.sendQuestion(id);
  ok(s1.ok && s1.step === 'waiting_send' && s1.scrubbed >= 4, J(s1));
  ok(!/Pat|555|example\.com|4111/.test(s1.answer), s1.answer);
  // He read it; the second yes on the clean text goes through. A test question never leaves.
  const s2 = await d.sendQuestion(id, { post: async () => { throw new Error('a test question was posted'); } });
  ok(s2.ok && s2.step === 'test_kept', J(s2));
  const t = d.ledgerTotals().find((x) => x.test);
  ok(t && t.answers === 1 && t.owed_to_you === 0.495 && t.status === 'test_not_owed', J(d.ledgerTotals()));
  ok(!d.ledgerTotals().some((x) => !x.test), 'a test answer counted as owed');
});

await test('his own people and places from memory are taken out', async () => {
  // The columns of memory/things.js ensureThings that the scrub reads (that module pulls in the models).
  run(`CREATE TABLE IF NOT EXISTS memory_things (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
       norm TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', kind TEXT)`);
  run(`INSERT INTO memory_things (name, norm, kind, aliases) VALUES ('Northvale', 'northvale', 'place', '[]'), ('Robin Sample', 'robinsample', 'person', '["Robin"]')`);
  const s = d.scrubAnswer('They drive to Northvale with Robin Sample and Robin on weekends.');
  ok(s.found >= 3 && !/Northvale|Robin/.test(s.text), J(s));
  ok(d.scrubAnswer('They want an electric car with four wheel drive.').found === 0, 'a clean answer was changed');
});

await test('no buyer address: ready to send, nothing leaves, nothing owed', async () => {
  const id = d.addQuestion({ ...Q, expires_at: Date.now() + 86400000 }, { source: 'buyer', buyer_id: 'b1', name: 'Example Motors' }).id;
  await d.runQuestion(id, { ask: fakeAsk });
  let posted = 0;
  const r = await d.sendQuestion(id, { post: async () => { posted++; } });
  ok(r.ok && r.step === 'ready_to_send' && posted === 0, J(r));
  ok(!d.ledgerTotals().some((x) => !x.test), 'owed before it was sent');
});

await test('with a buyer address the answer JSON alone is posted, then one ledger row: 99/1, owed, not paid', async () => {
  // The "buyer" is a stand-in on this machine.
  const got = [];
  const buyer = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push(b); res.end('{}'); }); });
  await new Promise((r) => buyer.listen(0, '127.0.0.1', r));
  ok(d.setBuyerEndpoint(`http://127.0.0.1:${buyer.address().port}/answers`).ok, 'endpoint refused');
  ok(!d.setBuyerEndpoint('not a url').ok, 'took a bad endpoint');
  const id = d.addQuestion({ ...Q, pay: 2, ref: 'q-77', expires_at: Date.now() + 86400000 }, { source: 'buyer', buyer_id: 'b1', name: 'Example Motors' }).id;
  await d.runQuestion(id, { ask: fakeAsk });
  const r = await d.sendQuestion(id);
  ok(r.ok && r.step === 'sent', J(r));
  ok(got.length === 1 && J(Object.keys(JSON.parse(got[0]))) === J(['question_ref', 'answer']) && JSON.parse(got[0]).question_ref === 'q-77', got[0]);
  ok(!/hatchback|plants/.test(got[0]), 'his raw lines left');
  await d.sendQuestion(id);   // again: nothing more
  const rows = d.ledgerRows().filter((x) => !x.test);
  ok(rows.length === 1 && rows[0].amount === 2 && rows[0].his === 1.98 && rows[0].project === 0.02 && rows[0].status === 'owed_not_paid' && rows[0].paid === false, J(rows));
  const t = d.ledgerTotals().find((x) => !x.test);
  ok(t.owed_to_you === 1.98 && t.to_project === 0.02 && t.paid === 0, J(t));
  buyer.close();
  d.setBuyerEndpoint('');
});

await test('no, and an offer that ended', async () => {
  const a = d.addQuestion(Q, { source: 'owner_test' }).id;
  ok(d.sayNo(a).step === 'declined' && (await d.runQuestion(a, { ask: fakeAsk })).code === 409, 'ran after no');
  const now = Date.now();
  const b = d.addQuestion({ ...Q, expires_at: now + 1000 }, { source: 'owner_test' }, now).id;
  ok((await d.runQuestion(b, { ask: fakeAsk, now: now + 5000 })).code === 410, 'ran after it ended');
  ok(d.dividendQuestion(b).step === 'expired', 'not marked expired');
});

await test('turned off: nothing runs or is sent', async () => {
  const id = d.addQuestion(Q, { source: 'owner_test' }).id;
  d.setDividendOn(false);
  ok((await d.runQuestion(id, { ask: fakeAsk })).error === 'dividend_off', 'ran while off');
  d.setDividendOn(true);
});

// ── The routes ───────────────────────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const who = req.headers['x-test-user'];
  if (who === 'owner') req.user = { id: 1, role: 'owner' };
  else if (who === 'person') req.user = { id: 7, role: 'user', person: true };
  next();
});
app.use('/api/v1/dividend', dividendRouter);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/v1/dividend`;
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const OWNER = { 'x-test-user': 'owner' };

await test('routes: owner only, a person and a stranger are refused', async () => {
  ok((await call('GET', '/', null, OWNER)).body.on === true, 'owner GET');
  ok((await call('GET', '/', null, { 'x-test-user': 'person' })).status === 403, 'person GET');
  ok((await call('GET', '/')).status === 403, 'stranger GET');
  ok((await call('POST', '/questions', Q, { 'x-test-user': 'person' })).status === 403, 'person added');
  ok((await call('POST', '/questions', Q)).status === 403, 'stranger added');
  ok((await call('PUT', '/', { on: 'yes' }, OWNER)).status === 400, 'took on: "yes"');
});

await test('routes: a signed buyer may add; a wrong, old or replayed signature may not', async () => {
  const KEY = 'k'.repeat(40);
  set('dividend_buyer_keys', JSON.stringify({ 'buyer-1': { name: 'Example Motors', key: KEY } }));
  const body = { ...Q, buyer: 'Someone Else', ref: 'r-1', expires_at: Date.now() + 86400000 };
  const ts = Date.now();
  const h = { 'x-pan-buyer': 'buyer-1', 'x-pan-buyer-ts': String(ts), 'x-pan-buyer-sig': d.signBuyer(KEY, ts, body) };
  const r = await call('POST', '/questions', body, h);
  ok(r.status === 200 && r.body.test === false, J(r));
  ok(d.dividendQuestion(r.body.id).buyer === 'Example Motors', 'buyer name came from the body');
  ok((await call('POST', '/questions', body, h)).status === 403, 'replay taken');
  const ts2 = Date.now() - 10 * 60_000;
  ok((await call('POST', '/questions', body, { ...h, 'x-pan-buyer-ts': String(ts2), 'x-pan-buyer-sig': d.signBuyer(KEY, ts2, body) })).status === 403, 'old signature taken');
  const ts3 = Date.now();
  ok((await call('POST', '/questions', { ...body, pay: 999 }, { ...h, 'x-pan-buyer-ts': String(ts3), 'x-pan-buyer-sig': d.signBuyer(KEY, ts3, body) })).status === 403, 'changed body taken');
  ok((await call('POST', '/questions', body, { ...h, 'x-pan-buyer': 'nobody' })).status === 403, 'unknown buyer taken');
});

await test('routes: run needs yes, send needs yes, no works, ledger answers', async () => {
  const id = (await call('POST', '/questions', Q, OWNER)).body.id;
  ok((await call('POST', `/questions/${id}/run`, {}, OWNER)).status === 400, 'ran without yes');
  ok((await call('POST', `/questions/${id}/send`, {}, OWNER)).status === 400, 'sent without yes');
  ok((await call('POST', `/questions/${id}/no`, {}, OWNER)).body.step === 'declined', 'no');
  const l = await call('GET', '/ledger', null, OWNER);
  ok(l.status === 200 && Array.isArray(l.body.rows) && Array.isArray(l.body.totals), J(l.body));
});

server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

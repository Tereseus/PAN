// His notes and reports by voice and from the app, complaints filed by ΠAN, the diagnosis, and the
// voice model never claiming a save no code did (his-reports.js, fault-reports.js, the owner Nov 28).
// Every line here is made up. No model is called: the diagnosis gets a stand in.
// Usage: node service/src/__tests__/his-reports.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-hisreports-'));
process.env.PAN_DEV = '1';
process.env.PAN_CRAFT_ID = '7';
process.env.PAN_COMMIT = 'abc1234';

const { run, all } = await import('../db.js');
const hr = await import('../his-reports.js');
const { faultReports, getReport, noteFault } = await import('../fault-reports.js');
const { benchContext } = await import('../bench-context.js');

const asked = [];
hr._setAsk(async (prompt, o) => { asked.push({ prompt, model: o.model }); return 'What went wrong: test. Likely cause: slow model. Fix: test.'; });

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

await t('note and report requests are read, with the body', () => {
  const cases = [
    ['Hey Pan, make a note that the spare key is in the blue box.', 'note', 'the spare key is in the blue box'],
    ['take a note: buy lightbulbs', 'note', 'buy lightbulbs'],
    ['note that the meeting moved to Thursday', 'note', 'the meeting moved to Thursday'],
    ['remember that my bike lock code is the old one', 'note', 'my bike lock code is the old one'],
    ['Pan, send report that pan is slow', 'report', 'pan is slow'],
    ['file a bug report about the music stopping', 'report', 'the music stopping'],
    ['report that the reply was cut off', 'report', 'the reply was cut off'],
    ['could you make a report saying the camera opened by itself', 'report', 'the camera opened by itself'],
  ];
  for (const [line, kind, body] of cases) {
    const r = hr.saveIntent(line);
    assert.ok(r, line);
    assert.equal(r.kind, kind, line);
    assert.equal(r.body, body, line);
  }
});

await t('lines that are not such requests are left alone', () => {
  for (const line of ['do you remember that song from the car?', 'remember that time we got lost in the rain',
    'what did I say about the note?', 'report the weather for tomorrow', 'I wrote a report on frogs today',
    'can you make a note app for me?', 'the teacher took a note of it', 'write a note to my sister saying hi',
    'what time is it']) {
    assert.equal(hr.saveIntent(line), null, line);
  }
});

await t('"make a note of that" keeps what came before it, or the last line of the talk', () => {
  const r = hr.saveIntent('I left the charger at the office. Hey Pan, make a note of that.');
  assert.equal(r.before, 'I left the charger at the office.');
  const kept = hr.voiceSave('I left the charger at the office. Hey Pan, make a note of that.', {});
  assert.equal(kept.response, 'Noted: You left the charger at the office.');
  assert.equal(hr.lastHistoryLine('User: what was the score\nPAN: Three to one for the home side.'), 'Three to one for the home side.');
});

await t('a voice note is kept and said back exactly', () => {
  const r = hr.voiceSave('Hey Pan, make a note that I need to call the plumber', {});
  assert.equal(r.saved, 'note');
  assert.equal(r.response, 'Noted: You need to call the plumber.');
  const row = all("SELECT content, item_type FROM memory_items WHERE item_type = 'note' ORDER BY id DESC LIMIT 1")[0];
  assert.equal(row.content, 'I need to call the plumber');
});

await t('"make a note of that" with nothing to point at asks, and keeps nothing', () => {
  const before = all("SELECT COUNT(*) AS c FROM memory_items")[0].c;
  const r = hr.voiceSave('make a note of that', { conversation_history: '' });
  assert.equal(r.saved, false);
  assert.match(r.response, /What should the note say/);
  assert.equal(all("SELECT COUNT(*) AS c FROM memory_items")[0].c, before);
});

await t('a voice report is kept with the last turns on that device, then diagnosed', async () => {
  await hr.afterTurn({ text: 'what is the capital of Peru', result: { intent: 'query', response: 'Lima.', timing: { path: 'reader', model: 'reader:test', total_ms: 900 } }, deviceId: 'phone-a' });
  await hr.afterTurn({ text: 'and how far is it', result: { intent: 'query', response: 'About a day by bus.', timing: { path: 'world', model: 'ollama:test', total_ms: 14200 } }, deviceId: 'phone-a' });
  const r = hr.voiceSave('send report that pan is slow', { device_id: 'phone-a' });
  assert.equal(r.saved, 'report');
  assert.equal(r.response, 'Saved a report: Pan is slow.');
  const row = getReport(r.report_id);
  assert.equal(row.kind, 'his_report');
  assert.equal(row.his_words, 'pan is slow');
  assert.equal(row.turns.length, 2);
  assert.deepEqual(Object.keys(row.turns[1]).sort(), ['at', 'cut', 'he_said', 'model', 'pan_said', 'path', 'reason', 'tools', 'topic', 'topic_id', 'total_ms']);
  assert.equal(row.turns[1].total_ms, 14200);
  assert.equal(row.craft, '7');
  assert.equal(row.commit, 'abc1234');
  const d = await hr.diagnose(r.report_id);
  assert.match(d, /Likely cause/);
  assert.match(asked.at(-1).prompt, /About a day by bus/);
  assert.match(asked.at(-1).model, /^(?:anthropic:|claude-)/, 'only his own Claude');
  assert.equal(getReport(r.report_id).diagnosis_model, asked.at(-1).model);
});

await t('the diagnosis prompt is anonymized', () => {
  const p = hr.diagnosisPrompt({ kind: 'complaint', his_words: 'mail me at someone@example.com', turns: [{ he_said: 'call +1 555 123 4567 now', pan_said: 'ok' }] });
  assert.ok(!p.includes('someone@example.com'));
  assert.ok(!p.includes('555 123 4567'));
});

await t('the diagnosis sees the tools used and what went to the screen (report 187)', () => {
  const p = hr.diagnosisPrompt({ kind: 'complaint', his_words: 'why did you only say that small part', turns: [{ he_said: 'why would it happen now', pan_said: 'Let me check. That is partly true.', path: 'smart_more', tools: ['WebSearch', 'WebSearch'], cut: { said_chars: 120, screen_chars: 204, shown: true } }] });
  assert.match(p, /Tools the model really used this turn: WebSearch, WebSearch/);
  assert.match(p, /120 chars said, 204 chars put on his screen/);
  const q = hr.diagnosisPrompt({ kind: 'complaint', his_words: 'x', turns: [{ he_said: 'a', pan_said: 'b' }] });
  assert.ok(!/Tools the model|Only part was said/.test(q));
});

await t('Don\'t remember and bench turns keep nothing and say so', async () => {
  const before = all("SELECT COUNT(*) AS c FROM memory_items")[0].c;
  const f = await benchContext.run({ bench: true, forget: true }, async () => hr.voiceSave('make a note that the gate code changed', {}));
  assert.equal(f.saved, false);
  assert.match(f.response, /Don't remember is on/);
  const b = await benchContext.run({ bench: true }, async () => hr.voiceSave('make a note that the gate code changed', {}));
  assert.equal(b.saved, false);
  assert.equal(all("SELECT COUNT(*) AS c FROM memory_items")[0].c, before);
});

await t('complaints: made up positive lines', () => {
  for (const [line, kind] of [['that\'s wrong', 'wrong'], ['No, that is not right.', 'wrong'], ['you didn\'t answer me', 'no_answer'],
    ['why didn\'t you answer?', 'no_answer'], ['that took forever', 'slow'], ['you\'re so slow', 'slow'], ['you suck', 'rude'],
    ['it keeps thinking I\'m talking to Claude', 'misread'], ['I was talking to you', 'misread'], ['that didn\'t work', 'broken'],
    ['that\'s not what I asked', 'wrong'], ['you misheard me', 'wrong']]) {
    assert.equal(hr.complaintOf(line), kind, line);
  }
});

await t('complaints: made up negative lines about other things', () => {
  for (const line of ['it took forever to find parking', 'the bus took forever this morning', 'my brother said that\'s wrong',
    'she didn\'t answer my texts', 'you didn\'t answer my email, did you see it', 'this movie sucks', 'the wifi is so slow today',
    'the printer doesn\'t work', 'Claude, that\'s wrong', 'what\'s wrong with the car', 'I wrote the wrong date on the form',
    'my teacher said the answer is wrong']) {
    assert.equal(hr.complaintOf(line), null, line);
  }
});

await t('a complaint needs ΠAN to have spoken in the last 2 minutes, and his own line', () => {
  const now = 1_000_000;
  assert.equal(hr.complaintTurn({ text: 'that took forever', sincePanMs: 4000, now }), 'slow');
  assert.equal(hr.complaintTurn({ text: 'that took forever', sincePanMs: 5 * 60_000, now }), null);
  assert.equal(hr.complaintTurn({ text: 'that took forever', prevSpokeAt: now - 30_000, now }), 'slow');
  assert.equal(hr.complaintTurn({ text: 'that took forever', now }), null);
  assert.equal(hr.complaintTurn({ text: 'that\'s wrong', sincePanMs: 2000, result: { reason: 'dictating' }, now }), null);
});

await t('a complaint is filed after the turn, one per 3 minutes, more merged into it', async () => {
  hr._resetAuto();
  const t0 = Date.now();
  await hr.afterTurn({ text: 'how tall is the tower', result: { intent: 'query', response: 'Three hundred metres.' }, deviceId: 'phone-b', now: t0 });
  const id1 = await hr.afterTurn({ text: 'that\'s wrong', result: { intent: 'query', response: 'Sorry.' }, deviceId: 'phone-b', sincePanMs: 3000, now: t0 + 5000 });
  assert.ok(id1);
  const id2 = await hr.afterTurn({ text: 'you\'re so slow', result: { intent: 'query', response: 'Sorry.' }, deviceId: 'phone-b', sincePanMs: 3000, now: t0 + 60_000 });
  assert.equal(id2, id1, 'merged');
  const row = getReport(id1);
  assert.equal(row.kind, 'complaint');
  assert.equal(row.his_words, 'that\'s wrong / you\'re so slow');
  assert.equal(row.times, 2);
  const id3 = await hr.afterTurn({ text: 'that didn\'t work', result: { intent: 'query', response: 'Sorry.' }, deviceId: 'phone-b', sincePanMs: 3000, now: t0 + 4 * 60_000 });
  assert.notEqual(id3, id1, 'a new one after 3 minutes');
  assert.equal(await hr.afterTurn({ text: 'the bus took forever', result: { intent: 'query', response: 'Ugh.' }, deviceId: 'phone-b', sincePanMs: 3000, now: t0 + 9 * 60_000 }), null);
});

await t('a complaint by meaning needs a clear lead over everyday talk (Dec 2)', () => {
  assert.equal(hr.complaintFromScores([{ cls: 'slow', s: 0.7 }, { cls: 'other', s: 0.6 }]), 'slow');
  assert.equal(hr.complaintFromScores([{ cls: 'slow', s: 0.7 }, { cls: 'other', s: 0.68 }]), null, 'too close to everyday talk');
  assert.equal(hr.complaintFromScores([{ cls: 'wrong', s: 0.5 }, { cls: 'other', s: 0.2 }]), null, 'not close enough to any complaint');
  assert.equal(hr.complaintFromScores([{ cls: 'other', s: 0.9 }, { cls: 'wrong', s: 0.6 }]), null);
});

await t('with no labels ready the patterns stand in', async () => {
  assert.equal(await hr.complaintFind('that took forever'), 'slow');
  assert.equal(await hr.complaintFind('what time is it'), null);
});

await t('an app report is kept with the device\'s turns and the app version', () => {
  const id = hr.appReport({ text: 'the answer cut off half way', appVersion: '0.5.70', device: 'phone-a' });
  const row = getReport(id);
  assert.equal(row.kind, 'app');
  assert.equal(row.app_version, '0.5.70');
  assert.ok(row.turns.length >= 2);
});

await t('the list keeps the old fields and adds the new ones; faults still count up', () => {
  noteFault('models', 'The backup voice model (test-model) timed out after 75 s', 'test-model timed out');
  noteFault('models', 'The backup voice model (test-model) timed out after 75 s', 'test-model timed out');
  const list = faultReports(50);
  const fault = list.find((r) => r.kind === 'fault');
  for (const k of ['id', 'part', 'what', 'version', 'detail', 'first_at', 'last_at', 'times', 'sent_at']) assert.ok(k in fault, k);
  for (const k of ['kind', 'his_words', 'turns', 'diagnosis', 'diagnosis_model', 'craft', 'app_version']) assert.ok(k in fault, k);
  assert.equal(fault.times, 2);
  assert.equal(fault.version, 'abc1234');
  assert.ok(list.some((r) => r.kind === 'his_report') && list.some((r) => r.kind === 'complaint'));
});

await t('the model may not claim a save no code did', () => {
  assert.equal(hr.honestReply('remind me to water the plants at six', 'Done, I\'ll remind you at six.'), "I can't set reminders yet, so nothing was saved.");
  assert.equal(hr.honestReply('add eggs to my shopping list', 'Added it to your list.'), "I can't keep lists yet, so nothing was added.");
  assert.match(hr.honestReply('remember this for me', 'Noted!'), /didn't save that/);
  // Only when he asked for it, and only when the reply claims it.
  assert.equal(hr.honestReply('what is two plus two', 'Noted, it is four.'), 'Noted, it is four.');
  assert.equal(hr.honestReply('remind me to call my aunt', 'I can\'t do reminders yet.'), 'I can\'t do reminders yet.');
  assert.equal(hr.honestReply('remind me to call my aunt', '[AMBIENT]'), '[AMBIENT]');
  assert.ok(hr.claimsAction('Done. I\'ve noted that.'));
  assert.ok(!hr.claimsAction('The note on the fridge says three.'));
});

await new Promise((r) => setTimeout(r, 1700));   // let the background diagnoses (stand in) finish
console.log(`${n} passed`);
process.exit(0);

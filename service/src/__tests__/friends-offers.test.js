// node --test service/src/__tests__/friends-offers.test.js
// Job offers between friends' hubs (board 1396): only words and numbers, said on the phone, answered
// yes or no by the owner, never run. Made-up names; sending is replaced by a stand in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { saveFriend, readOffer, offerLine, sendOffer, offersIn, offersOut, answerOffer, announceNewLetters } from '../friends.js';

const NOW = Date.parse('2026-12-12T10:00:00Z');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'offers-'));
  const dir = join(root, 'friends'), letters = join(root, 'letters');
  mkdirSync(join(letters, 'inbox'), { recursive: true });
  mkdirSync(join(dir, 'fabcdef0123'), { recursive: true });
  saveFriend('fabcdef0123', { name: 'Sam', port: 1, confirmed: true, their_device_on_me: 'dsam' }, dir);
  mkdirSync(join(dir, 'f0000000001'), { recursive: true });
  saveFriend('f0000000001', { name: 'Kim', port: 2, confirmed: false, their_device_on_me: 'dkim' }, dir);
  const box = (id, l) => writeFileSync(join(letters, 'inbox', `${id}.json`), JSON.stringify({ id, received_at: new Date(NOW).toISOString(), ...l }));
  return { root, dir, letters, box };
}

test('an offer is only what, how long and what it needs; anything else is dropped', () => {
  const o = readOffer({ offer_id: 'o0123456789ab', job: { what: '  render 12   looks ', minutes: 45.4, gpu: true, ram_gb: 999, run: 'rm -rf /', until: '2027-01-30T00:00:00Z' } }, NOW);
  assert.deepEqual(Object.keys(o).sort(), ['disk_gb', 'gpu', 'minutes', 'offer_id', 'ram_gb', 'until', 'what']);
  assert.equal(o.what, 'render 12 looks');
  assert.equal(o.minutes, 45);
  assert.equal(o.ram_gb, 64);
  assert.equal(o.until, new Date(NOW + 7 * 24 * 3600_000).toISOString(), 'at most a week');
  assert.equal(readOffer({ offer_id: 'o0123456789ab', job: { what: '', minutes: 5 } }, NOW), null);
  assert.equal(readOffer({ offer_id: '../x', job: { what: 'a', minutes: 5 } }, NOW), null);
  assert.equal(readOffer({ offer_id: 'o0123456789ab', job: { what: 'a', minutes: 'soon' } }, NOW), null);
});

test('the line said on the phone names the friend, the job and the time, with no dashes', () => {
  const line = offerLine('Sam', readOffer({ offer_id: 'o0123456789ab', job: { what: 'Render 12 looks.', minutes: 120, gpu: true } }, NOW));
  assert.equal(line, "Sam asks if your computer can run a job for them: Render 12 looks. It takes about 2 hours and uses the graphics card. You can say yes or no in Friends' ΠANs.");
  assert.doesNotMatch(line, /—|–| - /);
});

test('offers come in only from friends whose digits were checked; a yes goes back and is kept', async () => {
  const { root, dir, letters, box } = setup();
  box('l1', { from: 'dsam', from_name: 'Sam', kind: 'offer', text: 'render', data: { offer_id: 'o0123456789ab', job: { what: 'render 12 looks', minutes: 45, gpu: true } } });
  box('l2', { from: 'dkim', from_name: 'Kim', kind: 'offer', text: 'x', data: { offer_id: 'o0123456789ac', job: { what: 'mine coins', minutes: 45 } } });
  const ins = offersIn({ dir, letters, now: NOW });
  assert.equal(ins.length, 1);
  assert.equal(ins[0].friend_name, 'Sam');
  assert.equal(ins[0].answer, null);
  const sent = [];
  const send = async (id, l) => { sent.push([id, l]); return { ok: true }; };
  const a = await answerOffer('fabcdef0123', 'o0123456789ab', true, { dir, letters, send, now: NOW });
  assert.equal(a.answer.yes, true);
  assert.deepEqual(sent[0], ['fabcdef0123', { kind: 'answer', text: 'yes', data: { offer_id: 'o0123456789ab', yes: true } }]);
  assert.equal(offersIn({ dir, letters, now: NOW })[0].answer.yes, true);
  await assert.rejects(answerOffer('f0000000001', 'o0123456789ac', true, { dir, letters, send, now: NOW }), /no such offer/);
  // A day later the offer has run out: no yes any more, a no still goes.
  const later = NOW + 25 * 3600_000;
  await assert.rejects(answerOffer('fabcdef0123', 'o0123456789ab', true, { dir, letters, send, now: later }), /run out/);
  rmSync(root, { recursive: true, force: true });
});

test('my offer goes out as a letter, and their answer is matched to it and said', async () => {
  const { root, dir, letters, box } = setup();
  const sent = [];
  const o = await sendOffer('fabcdef0123', { what: 'render 3 looks', minutes: 20 }, { dir, send: async (id, l) => sent.push(l), now: NOW });
  assert.equal(sent[0].kind, 'offer');
  assert.equal(sent[0].data.offer_id, o.offer_id);
  await assert.rejects(sendOffer('fabcdef0123', { what: 'x' }, { dir, send: async () => {}, now: NOW }), /needs/);
  box('l3', { from: 'dsam', from_name: 'Sam', kind: 'answer', text: 'yes', data: { offer_id: o.offer_id, yes: true } });
  box('l4', { from: 'dsam', from_name: 'Sam', kind: 'answer', text: 'yes', data: { offer_id: 'o999999999999', yes: true } });
  const out = offersOut({ dir, letters });
  assert.equal(out.length, 1);
  assert.equal(out[0].answer.yes, true);
  const notes = [];
  const n = announceNewLetters((note) => notes.push(note.body), { dir, letters, now: NOW });
  assert.equal(n, 1, 'the answer to one of mine is said; an answer to nothing of mine is not');
  assert.deepEqual(notes, ['Sam said yes to your job: render 3 looks.']);
  rmSync(root, { recursive: true, force: true });
});

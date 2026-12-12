// node --test service/src/__tests__/friends.test.js
// Friends' hubs (board 1398): the shared link, the digits, and the letters that finish a friendship.
// Made-up names and keys; pan-link is replaced by a stand in that writes client.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { friendDigits, shareLink, readShareLink, hubKeyOf, listFriends, saveFriend, confirmFriend, sendLetter, handleKeysLetters } from '../friends.js';

const code = 'pan://pair?v=1&h=Jsq8wKAxue_9XztYAidVCXhrGfIQ6enBWGU8f4C-QRQ&k=xx&a=192.0.2.2';

test('the shared link carries the code after the # and nothing else reads as one', () => {
  const link = shareLink(code, 'Sam');
  assert.ok(link.startsWith('https://thepanproject.com/add#'));
  assert.deepEqual(readShareLink(link), { code, from: 'Sam' });
  assert.equal(readShareLink('https://elsewhere.example/add#' + link.split('#')[1]), null);
  assert.equal(readShareLink('https://thepanproject.com/add#bm9wZQ'), null);
  assert.equal(readShareLink(shareLink('https://evil.example/x', 'Sam')), null);
});

test('both sides get the same digits; another hub or another key gives others', () => {
  const key = hubKeyOf(code);
  assert.equal(key, 'Jsq8wKAxue/9XztYAidVCXhrGfIQ6enBWGU8f4C+QRQ=');
  const d = friendDigits(key, 'd4b46ff6a582a');
  assert.match(d, /^\d{3} \d{3}$/);
  assert.equal(friendDigits(key, 'd4b46ff6a582a'), d);
  assert.notEqual(friendDigits(key, 'd4b46ff6a582b'), d);
  assert.notEqual(friendDigits('kz/SB6WhkvdI2gYCNSolsC0ivYBbN4G0vER9xsnWJVw=', 'd4b46ff6a582a'), d);
});

test('nothing but the first keys letter goes before the digits are checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'friends-'));
  mkdirSync(join(dir, 'fabcdef0123'));
  saveFriend('fabcdef0123', { name: 'Sam', port: 1, confirmed: false }, dir);
  await assert.rejects(sendLetter('fabcdef0123', { kind: 'words', text: 'hi' }, dir), /digits/);
  assert.equal(confirmFriend('fabcdef0123', dir).confirmed, true);
  assert.equal(listFriends(dir)[0].confirmed, true);
  rmSync(dir, { recursive: true, force: true });
});

test('their code in a keys letter is paired with once, and the letter is handled, not shown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'friends-'));
  const letters = mkdtempSync(join(tmpdir(), 'letters-'));
  mkdirSync(join(letters, 'inbox'));
  writeFileSync(join(dir, 'me.json'), JSON.stringify({ hub_key: 'MYKEY' }));
  const letter = { id: 'x', from: 'dfriend00001', from_name: 'Sam', kind: 'keys', text: 'my side', data: { code, invite: 'i1' } };
  writeFileSync(join(letters, 'inbox', '1-dfriend00001.json'), JSON.stringify(letter));
  writeFileSync(join(letters, 'inbox', '2-dfriend00001.json'), JSON.stringify({ ...letter, id: 'y' }));
  let pairs = 0;
  const pair = async (c, name, { dir: d }) => {
    pairs++;
    const id = 'f0000000001';
    mkdirSync(join(d, id), { recursive: true });
    return { id, client: { hub_key: 'THEIRKEY', device_id: 'dme000000001', hub_name: 'Sam hub' } };
  };
  const done = await handleKeysLetters('Robin', { dir, letters, pair });
  assert.deepEqual(done, ['paired back with Sam']);
  assert.equal(pairs, 1);   // the second copy did not pair again
  const f = listFriends(dir)[0];
  assert.equal(f.their_device_on_me, 'dfriend00001');
  assert.equal(f.digits, friendDigits('MYKEY', 'dfriend00001'));
  assert.equal(f.confirmed, false);
  assert.deepEqual(readdirSync(join(letters, 'inbox')), []);
  rmSync(dir, { recursive: true, force: true }); rmSync(letters, { recursive: true, force: true });
});

test('new letters are said once, only from a friend whose digits were checked', async () => {
  const { announceNewLetters } = await import('../friends.js');
  const dir = mkdtempSync(join(tmpdir(), 'friends-'));
  const letters = mkdtempSync(join(tmpdir(), 'letters-'));
  mkdirSync(join(letters, 'inbox'));
  mkdirSync(join(dir, 'f0000000001')); mkdirSync(join(dir, 'f0000000002'));
  saveFriend('f0000000001', { name: 'Sam', confirmed: true, their_device_on_me: 'dsam00000001' }, dir);
  saveFriend('f0000000002', { name: 'Kim', confirmed: false, their_device_on_me: 'dkim00000001' }, dir);
  writeFileSync(join(letters, 'inbox', '1-a.json'), JSON.stringify({ id: 'a', from: 'dsam00000001', kind: 'words', text: 'see you at nine' }));
  writeFileSync(join(letters, 'inbox', '2-b.json'), JSON.stringify({ id: 'b', from: 'dkim00000001', kind: 'words', text: 'hello' }));
  writeFileSync(join(letters, 'inbox', '3-c.json'), JSON.stringify({ id: 'c', from: 'dsam00000001', kind: 'keys', data: {} }));
  const notes = [];
  assert.equal(announceNewLetters((n) => notes.push(n), { dir, letters }), 1);
  assert.equal(notes[0].body, 'Sam says: see you at nine.');
  assert.equal(notes[0].type, 'speak');
  assert.equal(announceNewLetters((n) => notes.push(n), { dir, letters }), 0);
  rmSync(dir, { recursive: true, force: true }); rmSync(letters, { recursive: true, force: true });
});

test('a code from a pan-link that does not say friend is refused (it would be a full device)', async () => {
  const { createInvite } = await import('../friends.js');
  const dir = mkdtempSync(join(tmpdir(), 'friends-'));
  const old = async () => ({ status: 200, body: { uri: code, expires: new Date(Date.now() + 60_000).toISOString(), device_ip: '192.0.2.9' } });
  await assert.rejects(createInvite('Sam', old, { dir }), /too old/);
  const now = async () => ({ status: 200, body: { uri: code, expires: new Date(Date.now() + 60_000).toISOString(), device_ip: '192.0.2.9', kind: 'friend' } });
  const { link } = await createInvite('Sam', now, { dir });
  assert.equal(readShareLink(link).code, code);
  rmSync(dir, { recursive: true, force: true });
});

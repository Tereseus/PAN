import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import { ensureKnownPeople, keepMessages, keepJudged, knownPeople, addPerson, changePerson, removePerson, linkAccount, personMessages, personByName } from '../known-people.js';

const T = 1_800_000_000_000;
const msg = (o = {}) => ({ app: 'com.discord', app_name: 'Discord', conversation: '', sender: 'Night Owl', text: 'what does the hub cost?', at: T, group: false, ...o });

describe('people he talks with on his other apps (board 1368)', () => {
  let db;
  beforeEach(() => { db = new Database(':memory:'); ensureKnownPeople(db); });

  it('a new sender is an account linked to nobody', () => {
    keepMessages(db, [msg(), msg({ text: 'and email?', at: T + 1 })]);
    const k = knownPeople(db);
    assert.equal(k.people.length, 0);
    assert.equal(k.unlinked.length, 1);
    assert.equal(k.unlinked[0].handle, 'Night Owl');
    assert.equal(k.unlinked[0].count, 2);
    assert.equal(k.unlinked[0].last_text, 'and email?');
  });

  it('naming an account makes a person who goes by the account name too', () => {
    const [m] = keepMessages(db, [msg()]);
    const l = linkAccount(db, m.account, { name: 'Alex' });
    assert.equal(l.ok, true);
    const p = knownPeople(db).people[0];
    assert.equal(p.name, 'Alex');
    assert.deepEqual(p.names, ['Night Owl']);
    assert.equal(p.accounts[0].app_name, 'Discord');
    assert.equal(knownPeople(db).unlinked.length, 0);
    assert.equal(personByName(knownPeople(db).people, 'night owl').name, 'Alex');
  });

  it('one person, accounts on several apps, messages from all of them', () => {
    const [a] = keepMessages(db, [msg()]);
    const [b] = keepMessages(db, [msg({ app: 'com.instagram.android', app_name: 'Instagram', sender: 'alex.k', text: 'tulips!', at: T + 5 })]);
    const { id } = addPerson(db, { name: 'Alex' });
    linkAccount(db, a.account, { person: id });
    linkAccount(db, b.account, { person: id });
    keepJudged(db, [a], { about: 'work', project: 'ΠAN', why: 'asks about the price' });
    keepJudged(db, [b], { about: 'nothing', project: null, why: 'a meme' });
    const picks = personMessages(db, id);
    assert.equal(picks.messages.length, 1);
    assert.equal(picks.messages[0].app_name, 'Discord');
    assert.equal(picks.hidden, 1);
    const all = personMessages(db, id, { all: true });
    assert.deepEqual(all.messages.map((x) => x.app_name), ['Instagram', 'Discord']);
    assert.deepEqual(knownPeople(db).people[0].names.sort(), ['Night Owl', 'alex.k']);
    assert.equal(knownPeople(db).people[0].picks_week, 1);   // the one that mattered (T is after now, so inside the week)
  });

  it('a message keeps its row before it is judged and is hidden from picks until then', () => {
    const [m] = keepMessages(db, [msg()]);
    const { id } = addPerson(db, { name: 'Alex' });
    linkAccount(db, m.account, { person: id });
    assert.equal(personMessages(db, id).messages.length, 0);
    assert.equal(personMessages(db, id, { all: true }).messages.length, 1);
  });

  it('renames, other names without repeats, unlink, remove keeps the messages', () => {
    const [m] = keepMessages(db, [msg()]);
    linkAccount(db, m.account, { name: 'Alex' });
    const id = knownPeople(db).people[0].id;
    const c = changePerson(db, id, { name: 'Alex K', names: ['Night Owl', 'night owl', 'Alex K', 'Lexi'] });
    assert.deepEqual(c.person.names, ['Night Owl', 'Lexi']);
    assert.equal(changePerson(db, id, { name: '  ' }).ok, false);
    linkAccount(db, m.account, { person: null });
    assert.equal(knownPeople(db).unlinked.length, 1);
    assert.equal(removePerson(db, id).ok, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages_in').get().n, 1);
    assert.equal(linkAccount(db, 999, { name: 'X' }).ok, false);
    assert.equal(linkAccount(db, m.account, { person: 999 }).reason, 'nobody');
  });

  it('a message with no sender is kept with no account', () => {
    const [m] = keepMessages(db, [msg({ sender: '' })]);
    assert.equal(m.account, null);
    assert.ok(m.row > 0);
  });
});

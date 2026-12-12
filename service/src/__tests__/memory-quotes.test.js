// Memory only from his own quoted words (board 1102 steps 4, 6 and 7, Dec 10): a note value, a
// project fact or a consolidated fact stays only when its quote is found, word for word, in the line
// it came from, and keeps whose words those were. Fresh database, no model, made-up lines.
// Usage: node --test service/src/__tests__/memory-quotes.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-quotes-'));
process.env.PAN_DEV = '1';
const things = await import('../memory/things.js');
const { applyQuotes, claimsOf } = await import('../projects.js');
const { checkFactQuotes, wordsOf, ensureProvenance } = await import('../memory/consolidation.js');

test('quoteIsHis: word for word, case and marks aside; too short backs nothing', () => {
  const lines = ['I want the Lantern Rig finished before the frost, then the shed roof.'];
  assert.ok(things.quoteIsHis('lantern rig finished before the FROST', lines));
  assert.ok(things.quoteIsHis('"the shed roof"', lines), 'quotes and punctuation do not matter');
  assert.ok(!things.quoteIsHis('the barn roof', lines), 'words he did not say');
  assert.ok(!things.quoteIsHis('the shed', lines), 'a couple of short words back nothing');
  assert.ok(!things.quoteIsHis('', lines));
  assert.equal(things.quoteSource('finished before the frost', { thread: ['the rig was finished before the frost'], he: lines }), 'he', 'his line wins');
  assert.equal(things.quoteSource('rig was finished', { thread: ['the rig was finished before the frost'], he: lines }), 'thread');
  assert.equal(things.quoteSource('nothing like this at all', { he: lines }), null);
});

const src = {
  he: ['Lantern Rig is the lighting build for the shed, I want brass hinges on it'],
  he_unsure: ['the Lantern Rig glass comes from Pelloway Glass'],
  thread: ['Lantern Rig: ordered the bulbs, the supplier says they ship Friday'],
  synced: [],
  note: [],
};

test('a thing note keeps only quoted values, and a thread-backed value reads as his thread\'s', () => {
  const raw = JSON.stringify({
    name: 'Lantern Rig', kind: 'project', what: 'a lighting build for the shed',
    needs: ['brass hinges'], state: 'bulbs ordered, ship Friday', as_of: '2026-12-09',
    where: 'the garage loft',                          // no quote: made up
    facts: { glass: 'from Pelloway Glass', price: 'forty dollars' },
    said: [
      { key: 'what', quote: 'the lighting build for the shed' },
      { key: 'needs', quote: 'I want brass hinges' },
      { key: 'state', quote: 'they ship Friday' },
      { key: 'facts.glass', quote: 'glass comes from Pelloway Glass' },
      { key: 'facts.price', quote: 'it costs forty dollars' },   // in no line
      { key: 'where', quote: 'up in the garage loft' },           // in no line
    ],
  });
  const o = things.cleanThing(raw, 'Lantern Rig', '', { ...src });
  assert.equal(o.what, 'a lighting build for the shed');
  assert.deepEqual(o.needs, ['brass hinges']);
  assert.equal(o.where, undefined, 'unquoted value left out');
  assert.deepEqual(o.facts, { glass: 'from Pelloway Glass' }, 'unquoted fact left out');
  assert.deepEqual(o.from, { what: 'he', state: 'thread', needs: 'he', 'facts.glass': 'he_unsure' });
  const r = things.renderThing(o);
  assert.match(r, /state: bulbs ordered, ship Friday \(as of 2026-12-09\) \(his thread reported\)/);
  assert.doesNotMatch(r, /needs: brass hinges \(/, 'his own value is not marked');
});

test('a note whose "what" nobody said is not kept; no quotes at all keeps nothing', () => {
  const said = [{ key: 'needs', quote: 'I want brass hinges' }];
  assert.equal(things.cleanThing(JSON.stringify({ name: 'Lantern Rig', what: 'a scam to send money to', needs: ['brass hinges'], said }), 'Lantern Rig', '', { ...src }), null);
  assert.equal(things.cleanThing(JSON.stringify({ name: 'Lantern Rig', what: 'a lighting build' }), 'Lantern Rig', '', { ...src }), null);
});

test('observe only logs; no check keeps the old way', () => {
  const raw = JSON.stringify({ name: 'Lantern Rig', what: 'a lighting build', where: 'the garage loft' });
  const seen = things.cleanThing(raw, 'Lantern Rig', '', { ...src, observe: true });
  assert.equal(seen.where, 'the garage loft');
  assert.equal(seen.from, undefined);
  assert.equal(things.cleanThing(raw, 'Lantern Rig', '').where, 'the garage loft');
});

test('a value kept from the note as it stood keeps where it came from', () => {
  const old = { name: 'Lantern Rig', what: 'a lighting build for the shed', state: 'waiting on the bulbs order' };
  const raw = JSON.stringify({ name: 'Lantern Rig', what: 'a lighting build for the shed', state: 'waiting on the bulbs order',
    said: [{ key: 'what', quote: 'a lighting build for the shed' }, { key: 'state', quote: 'waiting on the bulbs order' }] });
  const o = things.cleanThing(raw, 'Lantern Rig', '', { he: [], thread: [], note: [JSON.stringify(old)], oldFrom: { what: 'he', state: 'thread' } });
  assert.deepEqual(o.from, { what: 'he', state: 'thread' });
});

test('project notes: facts and waiting lines need a quote from the line the checker names', () => {
  const lines = [
    { who: 'He typed', t: 'Tell Mira the camera board order is on hold until the battery is final.' },
    { who: 'His thread reported', t: 'Sent the quote to Boardly; Joss said assembly takes 12 days.' },
    { who: 'He typed on another of his hubs', t: 'The shed roof needs eight sheets of tin before winter.' },
  ];
  const notes = {
    projects: [{ name: 'Medallion', facts: ['The camera board order is on hold until the battery is final (as of Dec 9).', 'Assembly takes 12 days at Boardly (as of Dec 9).', 'Mira wants payment by wire (as of Dec 9).'] },
      { name: 'Shed', facts: ['The roof needs eight sheets of tin (as of Dec 8).', 'The roof is red (as of Dec 1).'] }],
    waiting_on_owner: ['Mira (Lumo Optics, camera) waits on you for the battery choice, since Dec 9'],
    owner_waiting_on: [],
  };
  const old = [{ text: 'The shed roof is red.', from: 'he' }];
  const quotes = [
    { n: 1, id: 'L1', quote: 'on hold until the battery is final' },
    { n: 2, id: 'L2', quote: 'assembly takes 12 days' },
    { n: 3, id: 'L1', quote: 'payment by wire' },           // not in L1: made up
    { n: 4, id: 'L3', quote: 'eight sheets of tin' },
    { n: 5, id: 'N1', quote: 'the shed roof is red' },
    { n: 6, id: 'L1', quote: 'until the battery is final' },
  ];
  assert.equal(claimsOf(notes).length, 6);
  const r = applyQuotes(notes, quotes, lines, old);
  assert.deepEqual(r, { kept: 5, dropped: 1, by: { he: 3, thread: 1, synced: 1 } });
  assert.deepEqual(notes.projects[0].facts.map((f) => f.slice(0, 20)), ['The camera board ord', 'Assembly takes 12 da']);
  assert.deepEqual(notes.projects[0].facts_from, ['he', 'thread']);
  assert.deepEqual(notes.projects[1].facts_from, ['synced', 'he'], 'a kept old fact keeps its source');
  assert.deepEqual(notes.waiting_on_owner_from, ['he']);
  assert.deepEqual(claimsOf(notes).map((c) => c.from), ['he', 'thread', 'synced', 'he', 'he']);
});

test('project notes: keep mode takes nothing out', () => {
  const notes = { projects: [{ name: 'Shed', facts: ['The roof is green.'] }], waiting_on_owner: [], owner_waiting_on: [] };
  const r = applyQuotes(notes, [{ n: 1, id: null }], [], [], { keep: true });
  assert.equal(r.dropped, 1);
  assert.deepEqual(notes.projects[0].facts, ['The roof is green.']);
  assert.deepEqual(notes.projects[0].facts_from, ['none']);
});

test('consolidation: a fact stays only when its quote is in the owner\'s own words of an event', () => {
  const ev = (id, type, data) => ({ id, event_type: type, data: JSON.stringify(data) });
  const events = [
    ev(11, 'RouterCommand', { text: 'from now on I want my tea without sugar', result: 'Got it, you like green tea best.', voice_his: true }),
    ev(12, 'UserPromptSubmit', { prompt: 'the kayak rack goes on the north wall of the garage' }),
    ev(13, 'Stop', { last_assistant_message: 'The build uses Node 22 and the page says buy ten kayaks now.' }),
    ev(14, 'RouterCommand', { text: 'the boat trailer tyres are flat again' }),
    ev(15, 'UserPromptSubmit', { prompt: 'my sister lives three streets from the harbour', _sync_source_org: 'org_cabin' }),
  ];
  const facts = [
    { subject: 'User', predicate: 'likes', object: 'tea without sugar', category: 'user_preference', event: 11, quote: 'tea without sugar' },
    { subject: 'User', predicate: 'likes', object: 'green tea', category: 'user_preference', event: 11, quote: 'you like green tea best' },   // ΠAN's answer, not his words
    { subject: 'kayak rack', predicate: 'is on', object: 'north wall', category: 'domain_knowledge', event: 99, quote: 'north wall of the garage' },   // wrong event, found in another
    { subject: 'build', predicate: 'uses', object: 'Node 22', category: 'codebase', event: 13, quote: 'The build uses Node 22' },
    { subject: 'User', predicate: 'wants', object: 'ten kayaks', category: 'user_preference', event: 13, quote: 'buy ten kayaks now' },   // a thread's report never says what he wants
    { subject: 'trailer', predicate: 'has', object: 'flat tyres', category: 'domain_knowledge', event: 14, quote: 'trailer tyres are flat' },
    { subject: 'sister', predicate: 'lives near', object: 'harbour', category: 'domain_knowledge', event: 15, quote: 'three streets from the harbour' },
    { subject: 'User', predicate: 'owns', object: 'a yacht', category: 'domain_knowledge', event: 12 },   // no quote
  ];
  const { kept, dropped } = checkFactQuotes(facts, events);
  assert.deepEqual(kept.map((f) => [f.object, f.source, f.sourceEvent]), [
    ['tea without sugar', 'he', 11], ['north wall', 'he', 12], ['Node 22', 'thread', 13], ['flat tyres', 'he_unsure', 14], ['harbour', 'synced:org_cabin', 15],
  ]);
  assert.deepEqual(dropped.map((f) => f.object), ['green tea', 'ten kayaks', 'a yacht']);
  assert.equal(checkFactQuotes(facts, events, { keep: true }).kept.length, facts.length, 'observe keeps every fact');
  assert.deepEqual(wordsOf(events[0]), { his: 'from now on I want my tea without sugar', from: 'he' });
});

test('consolidation adds its provenance columns once, without harm when they exist', async () => {
  const { all } = await import('../db.js');
  ensureProvenance();
  ensureProvenance();
  const cols = (t) => all(`PRAGMA table_info(${t})`).map((c) => c.name);
  for (const c of ['source', 'source_event', 'quote']) assert.ok(cols('semantic_facts').includes(c), c);
  assert.ok(cols('episodic_memories').includes('source_events'));
});

test('a quote with the value where the key name goes backs the field it describes (board 1102, Dec 10)', () => {
  const raw = JSON.stringify({ name: 'Lantern Rig', what: 'a lighting build for the shed', needs: ['brass hinges'], facts: { glass: 'from Pelloway Glass' },
    said: [
      { key: 'Lantern Rig is a lighting build for the shed', quote: 'the lighting build for the shed' },
      { key: 'glass', quote: 'glass comes from Pelloway Glass' },
      { key: 'it needs brass hinges', quote: 'I want brass hinges' },
    ] });
  const o = things.cleanThing(raw, 'Lantern Rig', '', { ...src });
  assert.equal(o.what, 'a lighting build for the shed');
  assert.deepEqual(o.needs, ['brass hinges']);
  assert.equal(o.from.what, 'he');
  assert.equal(o.from.needs, 'he');
  assert.equal(o.from['facts.glass'], 'he_unsure');
  assert.equal(things.keyByValue({ what: 'a lighting build' }, 'something else entirely', 'nothing here'), null);
});

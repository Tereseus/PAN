// A line for a talk between two phones nearby that neither can translate (peer-translate.js,
// board 1202): the hub's translator first, the smart model only when that has nothing.
// Usage: node service/src/__tests__/peer-translate.test.js
const assert = (await import('node:assert/strict')).default;
const { translateForPeer, bigPrompt, languageName } = await import('../peer-translate.js');

const calls = [];
const local = (ok) => async (t, s, g) => { calls.push(['local', s, g]); return ok ? `[${g}] ${t}` : null; };
const big = (ok) => async (t, s, g) => { calls.push(['big', s, g]); return ok ? `{${g}} ${t}` : null; };

// The small translator answers: the big model is never asked.
calls.length = 0;
assert.deepEqual(await translateForPeer('Where is the station?', 'en', 'el', { local: local(true), big: big(true) }),
  { text: '[el] Where is the station?', by: 'local' });
assert.deepEqual(calls, [['local', 'en', 'el']]);

// The small one has nothing: the big model, as the last resort.
calls.length = 0;
assert.deepEqual(await translateForPeer('Hello', 'ja', 'el', { local: local(false), big: big(true) }), { text: '{el} Hello', by: 'smart' });
assert.deepEqual(calls.map((c) => c[0]), ['local', 'big']);

// A small translator that throws counts as nothing.
const r = await translateForPeer('Hi', 'en', 'ja', { local: async () => { throw new Error('down'); }, big: big(true) });
assert.equal(r.by, 'smart');

// Neither: null. Same language: the words as they are, nobody asked.
assert.equal(await translateForPeer('Hi', 'en', 'ja', { local: local(false), big: big(false) }), null);
calls.length = 0;
assert.deepEqual(await translateForPeer('Hi', 'en', 'EN', { local: local(true), big: big(true) }), { text: 'Hi', by: 'same' });
assert.equal(calls.length, 0);

// Nothing to translate, or no languages.
assert.equal(await translateForPeer('  ', 'en', 'el', { local: local(true), big: big(true) }), null);
assert.equal(await translateForPeer('Hi', '', 'el', { local: local(true), big: big(true) }), null);

// Long lines are cut before they go anywhere.
let seen = '';
await translateForPeer('x'.repeat(2000), 'en', 'el', { local: async (t) => { seen = t; return 'ok'; } });
assert.equal(seen.length, 600);

// The prompt holds the line and the two languages only.
assert.equal(languageName('el'), 'Greek');
const p = bigPrompt('Γεια σου', 'el', 'ja');
assert.ok(p.includes('from Greek into Japanese') && p.endsWith('Γεια σου'));

console.log('peer-translate: all passed');

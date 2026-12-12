// Board 1299 and 1133: the mods list, what a mod needs, and the gate before it switches on.
// Standalone: node service/src/__tests__/mods.test.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { modFrom, listMods, needsFrom, memoryFor, gateMod, findMod } from '../mods.js';

// ΠAN's own mods keep their own switch; a switch must be a hub endpoint.
const own = modFrom({ id: 'x-y', name: 'X', about: 'a', switch: '/api/v1/x', ready: true, builtin: true, needs: {} });
assert.equal(own.switch, '/api/v1/x'); assert.equal(own.ready, true);
assert.equal(modFrom({ id: 'x', name: 'X', switch: 'http://evil/x', ready: true, builtin: true }).ready, false, 'a switch must be a hub endpoint');
// A mod from outside gets the gated switch, whatever it says.
assert.equal(modFrom({ id: 'z', name: 'Z', switch: '/api/v1/dividend', ready: true }).switch, '/api/v1/mods/z/switch');
assert.equal(modFrom({ id: 'Bad Id', name: 'X' }), null);
assert.equal(modFrom({ name: '' }), null);

// Needs
assert.deepEqual(needsFrom(null).problems, ['It does not say what it needs.']);
assert.equal(needsFrom({ memory: 'everything' }).memory, 'none');
assert.ok(needsFrom({ memory: 'everything' }).problems.length === 1);
assert.ok(needsFrom({ camera: true }).problems[0].includes('camera'));

// Memory: the lower of what it asks and what the person allows; nothing by default.
assert.equal(memoryFor({ memory: 'allowed' }, undefined), 'none');
assert.equal(memoryFor({ memory: 'allowed' }, 'own'), 'own');
assert.equal(memoryFor({ memory: 'own' }, 'allowed'), 'own');
assert.equal(memoryFor({ memory: 'none' }, 'allowed'), 'none');

// The gate, on mods in a scratch folder.
const root = mkdtempSync(join(tmpdir(), 'pan-mods-'));
const put = (id, j, files = {}) => { mkdirSync(join(root, id)); writeFileSync(join(root, id, 'mod.json'), JSON.stringify({ id, name: id, ready: true, ...j })); for (const [f, t] of Object.entries(files)) writeFileSync(join(root, id, f), t); };
put('good', { about: 'Keeps score at a table game.', rule: 'Keep score when they say points.', needs: { memory: 'own', tools: ['guide_read'] } });
put('money', { needs: { money: true } });
put('coder', { needs: {} }, { 'index.js': 'require("child_process")' });
put('loud', { needs: { voice: true, tools: ['no_such_tool'] } });
put('quiet', {});
const toolNames = ['guide_read', 'phone_show'];
const safe = async () => ({ allowed: true, classification: 'safe', riskScore: 0, decision: 'allowed' });
const g = async (id, scan = safe) => gateMod(findMod(id, root), { root, toolNames, scan });
assert.deepEqual((await g('good')).problems, []);
assert.equal((await g('good')).ok, true);
assert.ok((await g('money')).problems.some((p) => p.includes('money')));
assert.ok((await g('coder')).problems.some((p) => p.includes('code of its own')));
const loud = await g('loud');
assert.ok(loud.problems.some((p) => p.includes('voice')) && loud.problems.some((p) => p.includes('no_such_tool')));
assert.ok((await g('quiet')).problems.includes('It does not say what it needs.'));
const bad = await g('good', async () => ({ allowed: false, classification: 'hostile', riskScore: 0.9, decision: 'blocked' }));
assert.ok(!bad.ok && bad.problems[0].includes('hostile'));
const off = await g('good', async () => ({ allowed: true, classification: 'unscanned', riskScore: 0, decision: 'skipped' }));
assert.ok(!off.ok, 'no safety scan, no switch');

// Rules of the mods switched on, only after a passed gate, with the memory the person allowed.
const { modRules } = await import('../mods.js');
const st = { mod_on_good: 'true', mod_gate_good: JSON.stringify({ ok: true }), mod_on_money: 'true', mod_gate_money: JSON.stringify({ ok: false }) };
let rules = modRules((k) => st[k] || '', root);
assert.ok(rules.includes('Keep score when they say points.') && rules.includes('none of their memory') && !rules.includes('money:'), rules);
st.mod_memory_good = 'allowed';
assert.ok(modRules((k) => st[k] || '', root).includes('only notes it kept itself'), 'the lower of ask and allow');
assert.equal(modRules(() => '', root), '');

// The real ones
const mods = listMods();
const dd = mods.find((m) => m.id === 'data-dividend');
assert.ok(dd && dd.ready && dd.switch === '/api/v1/dividend' && dd.builtin, 'the Data Dividend mod is listed');
assert.ok((await gateMod(dd)).ok, 'ΠAN\'s own mods pass');
console.log('mods ok');

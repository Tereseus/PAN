// The project gate decides by meaning only (project-focus.js routeProject, Dec 2): no word lists.
// Fake vectors stand in for the embedder. Usage: node service/src/__tests__/my-projects.test.js
const assert = (await import('node:assert/strict')).default;
const { routeProject, classScores, namesIn, focusNotes, BARS } = await import('../project-focus.js');

let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

const notes = {
  projects: [
    { name: 'Medallion', words: ['Mira', 'Lumo Optics'], topics: ['camera'], everyday: [] },
    { name: 'Work: Acme', words: ['Dana'], everyday: ['Work'] },
  ],
  waiting_on_owner: ['Mira (Lumo Optics, camera) waits on you for the address', 'Dana (work, Acme Dev) waits on you for an answer'],
  owner_waiting_on: ['Joss (Boardly, assembly) owes you quotes'],
  everyday_names: ['work'],
};
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };
// Axes: project, waiting, all_projects, other.
const refs = [
  { v: [1, 0, 0, 0], cls: 'project' }, { v: [0.95, 0.05, 0, 0.1], cls: 'project' }, { v: [0.9, 0, 0.1, 0.1], cls: 'project' },
  { v: [0, 1, 0, 0], cls: 'waiting' }, { v: [0.05, 0.95, 0, 0.1], cls: 'waiting' }, { v: [0, 0.9, 0, 0.2], cls: 'waiting' },
  { v: [0, 0, 1, 0], cls: 'all_projects' }, { v: [0.1, 0, 0.95, 0], cls: 'all_projects' }, { v: [0, 0.1, 0.9, 0.1], cls: 'all_projects' },
  { v: [0, 0, 0, 1], cls: 'other' }, { v: [0.1, 0, 0, 0.95], cls: 'other' }, { v: [0, 0.1, 0.1, 0.9], cls: 'other' },
];
const scorer = (v, projects = [{ project: 'Medallion', score: 0.8 }, { project: 'Work: Acme', score: 0.3 }]) =>
  async () => ({ classes: classScores(v, refs, { cos }), projects });

await test('a line close to project questions goes to the project path, in any language', async () => {
  // Same vector whatever the words: the decision is the meaning, not the language.
  for (const s of ['Did the camera ship yet?', 'Στάλθηκε η κάμερα;', 'カメラはもう出荷された？']) {
    const r = await routeProject(notes, s, { score: scorer([0.9, 0.05, 0.05, 0.2]) });
    assert.ok(r && !r.list, s);
    assert.deepEqual(r.hits, ['Medallion'], s);
  }
});

await test('the lists by meaning: waiting (both ways) and all projects', async () => {
  assert.equal((await routeProject(notes, 'Ποιος με περιμένει;', { score: scorer([0.05, 0.95, 0, 0.1]) })).list, 'waiting');
  assert.equal((await routeProject(notes, '今何に取り組んでる？', { score: scorer([0.05, 0, 0.95, 0.1]) })).list, 'all_projects');
});

await test('everyday lines stay out, even with a project word in them', async () => {
  assert.equal(await routeProject(notes, 'How do you say work in Greek?', { score: scorer([0.1, 0, 0, 0.95]) }), null);
  assert.equal(await routeProject(notes, 'Is Mira a nice name?', { score: scorer([0.3, 0, 0, 0.9]) }), null);
});

await test('a list needs a higher bar than a project question', async () => {
  assert.ok(BARS.list.at > BARS.project.at);
  // The same score passes as a project question (the answering model still checks it) but not as a
  // list, which code says with no model after it ("He never replied." scored 0.60 as waiting).
  const between = (BARS.list.at + BARS.project.at) / 2;
  const fixed = (cls) => async () => ({ classes: [{ cls, s: between }, { cls: 'other', s: between - 0.2 }], projects: [{ project: 'Medallion', score: 0.7 }] });
  assert.equal(await routeProject(notes, 'He never replied.', { score: fixed('waiting') }), null);
  assert.ok((await routeProject(notes, 'Did the camera ship?', { score: fixed('project') }))?.hits?.length);
});

await test('an everyday word in a waiting line\'s brackets is no name ("work", Dec 2)', async () => {
  const names = namesIn(notes).map((w) => w.toLowerCase());
  assert.ok(!names.includes('work'));
  assert.ok(names.includes('mira') && names.includes('dana'));
});

await test('a name picks which project; the waiting lines that name it go with it', async () => {
  const r = await routeProject(notes, 'What does Dana need?', { score: scorer([0.9, 0.1, 0, 0.2], [{ project: 'Medallion', score: 0.7 }, { project: 'Work: Acme', score: 0.6 }]) });
  assert.deepEqual(r.hits, ['Work: Acme']);
  const f = focusNotes(notes, 'What does Dana need?', r);
  assert.equal(f.scope, 'one+waiting');
  assert.deepEqual(f.notes.waiting_on_owner, ['Dana (work, Acme Dev) waits on you for an answer']);
});

await test('no score (labelled lines not ready, embedder down): the usual path', async () => {
  assert.equal(await routeProject(notes, 'Did the camera ship?', { score: async () => null }), null);
  assert.equal(await routeProject(notes, 'Did the camera ship?', {}), null);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

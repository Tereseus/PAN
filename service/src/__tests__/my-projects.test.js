// "What about my other projects?" is answered with the project names from his notes (board 1187).
// Usage: node service/src/__tests__/my-projects.test.js
const assert = (await import('node:assert/strict')).default;
const { routeProject, MY_PROJECTS } = await import('../project-focus.js');

let failed = 0;
async function test(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

const notes = { projects: [{ name: 'Medallion', topics: ['screen'] }, { name: 'The game', topics: ['map'] }], waiting_on_owner: [], owner_waiting_on: [] };

await test('asks about his projects in general', async () => {
  for (const s of ["You only ever bring up the garden. What about my other projects?", 'What projects do I have?',
    'What am I working on these days?', 'tell me about my current projects']) {
    assert.equal(MY_PROJECTS.test(s), true, s);
    assert.deepEqual(await routeProject(notes, s, {}), { list: 'all_projects' }, s);
  }
});

await test('not a question about all of them', async () => {
  for (const s of ['How is the weather?', "What's my project's deadline?", 'I worked on projects all day']) assert.equal(MY_PROJECTS.test(s), false, s);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);

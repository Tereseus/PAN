// Another assistant's app in front on the device (board 1061, app other_assistant): ΠAN answers only
// a line that names it or follows the assistant button. Fresh database in a temp folder; no model
// is called for the quiet turns. Usage: node service/src/__tests__/other-assistant.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-other-assistant-'));
process.env.PAN_DEV = '1';
const { routeStream } = await import('../router.js');

let failed = 0;
async function done(text, context) {
  for await (const ev of routeStream(text, { source: 'phone', device_id: 'car-test', conversation_history: '', ...context })) {
    if (ev?.type === 'done') return ev.result;
  }
  return null;
}
async function t(name, fn) { try { await fn(); console.log('ok', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }

await t('a line to the Claude app is not answered', async () => {
  const r = await done('write me a short note for the team about the launch', { other_assistant: 'claude' });
  if (r?.reason !== 'other_assistant') throw new Error(`got ${JSON.stringify(r).slice(0, 200)}`);
});
await t('a line that names ΠAN still is', async () => {
  const r = await done('Pan, what time is it', { other_assistant: 'claude', signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (r?.reason === 'other_assistant') throw new Error('kept quiet on a named line');
});
await t('the assistant button still counts', async () => {
  const r = await done('what time is it', { other_assistant: 'claude', addressed_now: true, signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (r?.reason === 'other_assistant') throw new Error('kept quiet after the button');
});
console.log(failed ? `other-assistant: ${failed} failed` : 'other-assistant: all passed');
process.exit(failed ? 1 : 0);

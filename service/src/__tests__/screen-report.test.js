import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { reportFrom, startsWithShow, spokenFromReport, sendReport, REPORT_MAX } from '../screen-report.js';
import { takeNotesFor } from '../phone-notes.js';

// The router is loaded against an empty data folder, never the real one.
let plainAsReply;
beforeAll(async () => {
  process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-screen-report-'));
  process.env.PAN_DEV = '1';
  ({ plainAsReply } = await import('../router.js'));
}, 60_000);

async function* pieces(...parts) { for (const p of parts) yield p; }
async function run(stream, max, onReport) {
  let out = '';
  for await (const c of plainAsReply(stream, max, onReport)) out += c;
  await new Promise((r) => setTimeout(r, 20));   // the report is read in the background
  return out;
}

describe('screen report', () => {
  it('finds the report after the [SHOW] line', () => {
    expect(reportFrom(' \n[SHOW]\n## Steps\n1. One\n2. Two\n')).toBe('## Steps\n1. One\n2. Two');
    expect(reportFrom('[ show ]\n| a | b |\n|---|---|\n| 1 | 2 |')).toBe('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(reportFrom('[SHOW]\n```markdown\n- a\n- b\n```')).toBe('- a\n- b');
    expect(reportFrom('[SHOW]\n- a\n[/SHOW] trailing words')).toBe('- a');
    expect(reportFrom('[AMBIENT]')).toBe('');
    expect(reportFrom('')).toBe('');
    expect(reportFrom('[SHOW]\n' + 'x\n'.repeat(REPORT_MAX)).length).toBeLessThanOrEqual(REPORT_MAX);
  });

  it('reads a [SHOW] tag at the start only once it is whole', () => {
    expect(startsWithShow('[SHOW]')).toBe(true);
    expect(startsWithShow(' "[ show ]')).toBe(true);
    expect(startsWithShow('[SH')).toBe(null);
    expect(startsWithShow('[WAIT]')).toBe(false);
    expect(startsWithShow('Sure.')).toBe(false);
  });

  it('says the first plain line when nothing was said before the report', () => {
    expect(spokenFromReport('## Your three options\n- **Train**: 2 h. Cheap.')).toBe('Your three options');
    expect(spokenFromReport('| a | b |\n|---|---|')).toBe('a  b');
    expect(spokenFromReport('')).toBe('');
  });

  it('sends the report as a note to the device that asked, and keeps nothing from a bench device', () => {
    const timed = [];
    const n = sendReport({ report_device: 'Phone-X', turn_id: 't1', device_id: 'phone-x' }, '- a\n- b', { record: (r) => timed.push(r) });
    expect(n.type).toBe('report');
    expect(n.to_device).toBe('phone-x');
    expect(n.body).toBe('- a\n- b');
    expect(timed[0]).toMatchObject({ stage: 'report', chars: 7 });
    const got = takeNotesFor({ key: 'phone-x' });
    expect(got.some((x) => x.type === 'report' && x.data.turn === 't1')).toBe(true);
    expect(sendReport({ report_device: 'x-bench' }, '- a')).toMatchObject({ bench: true });
    expect(sendReport({ report_device: 'x' }, '  ')).toBe(null);
  });

  it('speaks up to the marker and sends what follows to the screen', async () => {
    let rep = null;
    const out = await run(pieces('Here are the steps. ', 'Two more words.\n[SHOW]\n## Steps\n1. One\n', '2. Two'), 3, (md) => { rep = md; });
    expect(JSON.parse(out).response).toBe('Here are the steps. Two more words.');
    expect(rep).toBe('## Steps\n1. One\n2. Two');
  });

  it('keeps reading for a report after the spoken reply hits its sentence cap', async () => {
    let rep = null;
    const out = await run(pieces('The first sentence is long enough. The second one is long too. A third sentence goes here now. And a fourth one ends it.\n[SHOW]\n- a'), 3, (md) => { rep = md; });
    expect(JSON.parse(out).response).toBe('The first sentence is long enough. The second one is long too. A third sentence goes here now.');
    expect(rep).toBe('- a');
  });

  it('without a device that shows reports, nothing changes and the model is stopped', async () => {
    let stopped = false;
    async function* s() { try { yield 'Fine. '; yield 'Done.\n[SHOW]\n- a'; yield ' more'; } finally { stopped = true; } }
    const out = await run(s(), 3, null);
    expect(JSON.parse(out).response).toBe('Fine. Done.');
    expect(stopped).toBe(true);
  });

  it('a reply with no report sends nothing to the screen', async () => {
    let rep = null;
    const out = await run(pieces('Just a plain answer.'), 3, (md) => { rep = md; });
    expect(JSON.parse(out).response).toBe('Just a plain answer.');
    expect(rep).toBe(null);
  });

  it('everything on the screen and nothing said: the first line is said', async () => {
    let rep = null;
    const out = await run(pieces('[SHOW]\n## Packing list\n- tent\n- stove'), 3, (md) => { rep = md; });
    expect(JSON.parse(out).response).toBe('Packing list');
    expect(rep).toBe('## Packing list\n- tent\n- stove');
  });

  it('[WAIT] still holds the floor with reports on', async () => {
    const out = await run(pieces('[WAIT]'), 3, () => {});
    expect(JSON.parse(out)).toMatchObject({ hold: true });
  });
});

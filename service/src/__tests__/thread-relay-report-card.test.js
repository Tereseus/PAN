// A report's answer from a thread comes back as a quiet card, never read out (board 1363, Dec 10).
// Made-up threads and answers. Runs standalone on a fresh database.
// Usage: node service/src/__tests__/thread-relay-report-card.test.js
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import assert from 'node:assert/strict';

process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-relay-report-'));
process.env.PAN_DEV = '1';
const { reportCard } = await import('../thread-relay.js');

const answered = reportCard({ id: 'tr_1', source: 'report', status: 'replied', title: 'Linux PAN', reply: 'Fixed the echo check.' });
assert.equal(answered.type, 'report');
assert.match(answered.body, /Your report, answered by the .* thread/);
assert.match(answered.body, /Fixed the echo check\./);

const failed = reportCard({ id: 'tr_2', source: 'report', status: 'failed', title: 'Linux PAN', error: 'the relay never picked it up' });
assert.match(failed.body, /did not reach/);
assert.match(failed.body, /never picked it up/);

// Passed to a stand-in: that job's answer makes the card.
assert.equal(reportCard({ id: 'tr_3', source: 'report', status: 'failed', title: 'X', error: 'out of usage; passed to Y (tr_abc123)' }), null);
// Not a report: no card.
assert.equal(reportCard({ id: 'tr_4', source: 'voice', status: 'replied', title: 'X', reply: 'ok' }), null);
console.log('thread-relay-report-card: 6 checks pass');
process.exit(0);

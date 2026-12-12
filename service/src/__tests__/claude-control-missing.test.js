// Board 1200: with no claude program on the computer, Claude Control is not started and not
// respawned, and its status says the program is missing (the steward then marks it stopped).
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('no claude program: not started, status says missing', async () => {
  process.env.CLAUDE_BIN = 'no-such-claude-program-1200';
  const cc = await import('../claude-control.js');
  assert.equal(cc.claudeMissing({ fresh: true }), true);
  assert.equal(cc.startClaudeControl(), null);
  const s = cc.getStatus();
  assert.equal(s.running, false);
  assert.equal(s.missing, true);
  assert.equal(s.was_missing, true);
});

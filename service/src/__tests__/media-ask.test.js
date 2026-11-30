import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaAsk, mediaTurn } from '../media-ask.js';

test('what he asks of the music', () => {
  const cases = {
    'Pan, turn the music down a bit.': ['down', 1], 'turn it up': ['up', 2], 'louder please': ['up', 2],
    'make it quieter': ['down', 2], 'turn the volume down a lot': ['down', 4], 'pause the music': ['pause', 0],
    'resume the music': ['play', 0], 'next song': ['next', 0], 'skip this song': ['next', 0], 'play the previous song': ['previous', 0],
  };
  for (const [s, [op, steps]] of Object.entries(cases)) assert.deepEqual(mediaAsk(s), { op, steps }, s);
  for (const s of ['the music was too loud last night', 'he turned it down', 'turn down for what', 'what song is this', 'stop the timer', 'turn off the lights', 'turn the TV down'])
    assert.equal(mediaAsk(s), null, s);
});

test('the turn: an action for the phone, said by code; "turn it up" only while music plays', () => {
  const t = mediaTurn('Pan, turn the music down a bit.', { device_id: 'x-bench' });
  assert.equal(t.response, 'Turning it down.');
  assert.deepEqual(t.actions[0], { target: 'device', device_type: 'phone', type: 'media', args: { op: 'down', steps: '1' } });
  assert.equal(mediaTurn('turn it up', { device_id: 'x-bench' }), null, 'could be the heating');
  assert.equal(mediaTurn('turn it up', { device_id: 'x-bench', media_playing: true }).actions[0].args.op, 'up');
});

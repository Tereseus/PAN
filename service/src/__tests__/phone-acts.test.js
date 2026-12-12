import { describe, it, expect } from 'vitest';
import { grantSearch, turnRecord, SMART_TOOL_NAMES } from '../memory-tool.js';
import { runTool, PHONE_ACTS_MIN } from '../smart-tools.js';

// The phone's own acts with no shell (board 1332, app 0.5.133): sent with the reply as actions.
const his = (line, over = {}) => turnRecord({ turn_id: `t-${Math.random()}`, device_id: `pixel-${Math.random()}`, source: 'phone-pixel', voice_his: true, ...over }, line);
const keyFor = (rec) => grantSearch(Date.now(), 60_000, rec);

describe('phone acts without the shell', () => {
  it('are on the endpoint', () => {
    for (const n of ['phone_app', 'phone_flashlight', 'phone_config_page']) expect(SMART_TOOL_NAMES).toContain(n);
    expect(PHONE_ACTS_MIN).toBe(262);
  });
  it('open an app goes to the phone as an action', async () => {
    const rec = his('open spotify');
    const r = await runTool('phone_app', { key: keyFor(rec), app: 'Spotify' });
    expect(r.isError).toBeFalsy();
    expect(rec.effects.actions).toEqual([{ target: 'device', device_type: 'phone', type: 'open_app', args: { app: 'Spotify' } }]);
  });
  it('the flashlight is on unless he said off', async () => {
    const a = his('flashlight on'), b = his('flashlight off');
    await runTool('phone_flashlight', { key: keyFor(a), on: 'on' });
    await runTool('phone_flashlight', { key: keyFor(b), on: 'off' });
    expect(a.effects.actions[0].args).toEqual({ on: 'on' });
    expect(b.effects.actions[0].args).toEqual({ on: 'off' });
  });
  it('a Settings page is one of the known ones, else the main page', async () => {
    const a = his('open the wifi settings'), b = his('open the settings for my face');
    await runTool('phone_config_page', { key: keyFor(a), page: 'WiFi' });
    await runTool('phone_config_page', { key: keyFor(b), page: 'face unlock' });
    expect(a.effects.actions[0].args).toEqual({ page: 'wifi' });
    expect(b.effects.actions[0].args).toEqual({ page: 'main' });
  });
  it('a line not from a phone, or another voice, does nothing', async () => {
    const pc = his('open spotify', { source: 'pc-desk' });
    expect((await runTool('phone_app', { key: keyFor(pc), app: 'Spotify' })).isError).toBe(true);
    const other = his('open spotify', { voice_his: false });
    expect((await runTool('phone_app', { key: keyFor(other), app: 'Spotify' })).isError).toBe(true);
    expect(pc.effects.actions).toEqual([]);
    expect(other.effects.actions).toEqual([]);
  });
});

describe('phone acts are moves (Dec 8)', () => {
  it('a photo\'s words in front of the model do not hold them; another voice still does', async () => {
    const rec = turnRecord({ turn_id: `t-${Math.random()}`, device_id: 'pixel-move', source: 'phone-pixel', voice_his: true }, 'turn on the flashlight');
    rec.outside = true; rec.outsideFrom = ['camera'];
    const key = grantSearch(Date.now(), 60_000, rec);
    expect((await runTool('phone_flashlight', { key, on: 'on' })).isError).toBeFalsy();
    expect(rec.effects.actions[0].type).toBe('flashlight');
  });
});

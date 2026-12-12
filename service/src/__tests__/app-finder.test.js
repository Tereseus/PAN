import { describe, it, expect } from 'vitest';
import { packagesIn, match, sayFound } from '../app-finder.js';

const OUT = `priority=0 preferredOrder=0 match=0x108000 specificIndex=0 isDefault=true
com.tplink.iot/com.tplink.iot.view.MainActivity
com.wizconnected.wiz2/.MainActivity
com.chase.sig.android/com.chase.sig.android.activity.HomeActivity
com.spotify.music/com.spotify.music.MainActivity
com.example.unknown/.Main
com.roborock.smart/com.roborock.MainActivity`;

describe('app and device finder (board 1279)', () => {
  it('reads the package names from the app list', () => {
    expect(packagesIn(OUT)).toEqual(['com.chase.sig.android', 'com.example.unknown', 'com.roborock.smart', 'com.spotify.music', 'com.tplink.iot', 'com.wizconnected.wiz2']);
  });
  it('matches known apps, never a money app, and says how', () => {
    const items = match(packagesIn(OUT), { haOn: true, haDomains: new Set(['wiz']), found: new Set(['tplink']), money: new Set(['com.chase.sig.android']) });
    const by = Object.fromEntries(items.map((i) => [i.pkg, i.state]));
    expect(by).toEqual({ 'com.wizconnected.wiz2': 'connected', 'com.spotify.music': 'ready', 'com.tplink.iot': 'found', 'com.roborock.smart': 'sign_in' });
    expect(items.map((i) => i.pkg)).not.toContain('com.chase.sig.android');
  });
  it('asks for Home Assistant first when it is not connected', () => {
    const items = match(['com.wizconnected.wiz2'], { haOn: false, money: new Set() });
    expect(items[0].state).toBe('needs_ha');
  });
  it('says it in one short line', () => {
    const items = match(packagesIn(OUT), { haOn: true, haDomains: new Set(['wiz']), found: new Set(['tplink']), money: new Set() });
    expect(sayFound(items)).toBe('I already drive WiZ. I can add Tapo with your yes. Roborock needs your sign in once inside Home Assistant.');
  });
});

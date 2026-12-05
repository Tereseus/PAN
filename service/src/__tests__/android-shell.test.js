import { describe, it, expect } from 'vitest';
import { checkAction, createYes, ACTIONS } from '../android-shell.js';

describe('android shell actions (board 1233)', () => {
  it('turns a named action into an argument list, never a command line', () => {
    expect(checkAction('dumpsys', { service: 'battery' })).toMatchObject({ level: 'read', argv: ['dumpsys', 'battery'] });
    expect(checkAction('settings_get', { namespace: 'global', key: 'adb_wifi_enabled' }).argv).toEqual(['settings', 'get', 'global', 'adb_wifi_enabled']);
    expect(checkAction('usb_tether', { on: true })).toMatchObject({ level: 'act', argv: ['svc', 'usb', 'setFunctions', 'ncm'] });
    expect(checkAction('usb_tether', { on: false }).argv).toEqual(['svc', 'usb', 'setFunctions']);
    expect(checkAction('force_stop', { package: 'com.android.ar.camera' }).argv).toEqual(['am', 'force-stop', 'com.android.ar.camera']);
    expect(checkAction('install', { path: '/data/local/tmp/pan.apk' }).argv).toEqual(['pm', 'install', '-r', '/data/local/tmp/pan.apk']);
  });

  it('refuses anything off the list or with a value that could carry a second command', () => {
    expect(checkAction('rm', {}).error).toMatch(/unknown action/);
    expect(checkAction('dumpsys', { service: 'battery; reboot' }).error).toBeTruthy();
    expect(checkAction('force_stop', { package: 'com.x; reboot' }).error).toBeTruthy();
    expect(checkAction('settings_put', { namespace: 'global', key: 'k', value: 'a;reboot' }).error).toBeTruthy();
    expect(checkAction('settings_put', { namespace: 'global', key: 'k', value: '$(id)' }).error).toBeTruthy();
    expect(checkAction('install', { path: '/sdcard/../data/x.apk' }).error).toBeTruthy();
    expect(checkAction('usb_tether', { on: 'yes' }).error).toBeTruthy();
    expect(checkAction('dumpsys', { service: 'activity', section: 'service' }).error).toBeTruthy();
  });

  it('every act action reads back in plain words', () => {
    for (const [name, a] of Object.entries(ACTIONS)) expect(['read', 'act']).toContain(a.level, name);
    expect(checkAction('usb_tether', { on: true }).say).toBe('turn USB tethering on');
  });

  it('a yes counts once, for the same device, action and arguments, within the time', () => {
    let t = 1000;
    const y = createYes({ now: () => t, ms: 60_000 });
    const a = y.ask('pixel-10-pro', 'usb_tether', { on: true }, 'turn USB tethering on');
    expect(a.read_back).toBe('Turn USB tethering on on pixel-10-pro. Say yes to do it.');
    expect(y.take(a.yes_id, 'pixel-10-pro', 'usb_tether', { on: false })).toBe(false);
    expect(y.take(a.yes_id, 'other-phone', 'usb_tether', { on: true })).toBe(false);
    expect(y.take(a.yes_id, 'pixel-10-pro', 'usb_tether', { on: true })).toBe(true);
    expect(y.take(a.yes_id, 'pixel-10-pro', 'usb_tether', { on: true })).toBe(false);
    const b = y.ask('pixel-10-pro', 'force_stop', { package: 'a.b' }, 'close the app a.b');
    t += 61_000;
    expect(y.take(b.yes_id, 'pixel-10-pro', 'force_stop', { package: 'a.b' })).toBe(false);
  });
});

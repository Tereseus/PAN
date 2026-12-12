import { describe, it, expect } from 'vitest';
import { startLine, checkStart, startShell } from '../android-shell-start.js';
import { checkAction } from '../android-shell.js';

const APK = '/data/app/~~x==/dev.pan.app-y==/base.apk';
const ok = { ip: '192.0.2.40', connect_port: 37000, apk: APK, uid: 10065, pkg: 'dev.pan.app' };

describe('starting the shell from the hub (boards 1233, 1332)', () => {
  it('builds the one start line itself, from a checked path and user id', () => {
    expect(startLine(APK, 10065)).toBe(`for p in $(pgrep -f dev.pan.app.shell.ShellServer); do [ $p != $$ ] && kill $p; done; sleep 1; CLASSPATH=${APK} setsid app_process /system/bin dev.pan.app.shell.ShellServer 10065 </dev/null >/data/local/tmp/pan-shell.log 2>&1 &`);
    expect(() => startLine('/x.apk; reboot', 10065)).toThrow();
    expect(() => startLine(APK, 2000)).toThrow();
  });

  it('takes only a home address, real ports and a six digit code', () => {
    expect(checkStart(ok)).toMatchObject({ ip: '192.0.2.40', connectPort: 37000, code: null });
    expect(checkStart({ ...ok, code: '123 456', pair_port: 41000 })).toMatchObject({ code: '123456', pairPort: 41000 });
    expect(checkStart({ ...ok, ip: '203.0.113.8' }).error).toMatch(/home network/);
    expect(checkStart({ ...ok, code: '12345', pair_port: 41000 }).error).toMatch(/six digits/);
    expect(checkStart({ ...ok, pkg: 'a; reboot' }).error).toBeTruthy();
    expect(checkStart({ ...ok, apk: '/sdcard/x.apk && reboot' }).error).toBeTruthy();
  });

  it('pairs only with a code, then connects, grants, starts, checks and disconnects', async () => {
    const calls = [];
    const exec = async (_adb, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'pair') return { ok: true, out: 'Successfully paired to 192.0.2.40:41000' };
      if (args[0] === 'connect') return { ok: true, out: 'connected to 192.0.2.40:37000' };
      if (args.includes('cat')) return { ok: true, out: 'pan-shell 2 up as uid 2000, answering uid 10065' };
      return { ok: true, out: '' };
    };
    const r = await startShell({ ...ok, code: '123456', pair_port: 41000 }, { adb: 'adb', exec, settleMs: 0 });
    expect(r.ok).toBe(true);
    expect(calls[0]).toBe('pair 192.0.2.40:41000 123456');
    expect(calls[1]).toBe('connect 192.0.2.40:37000');
    expect(calls[2]).toBe('-s 192.0.2.40:37000 shell pm grant dev.pan.app android.permission.WRITE_SECURE_SETTINGS');
    expect(calls[3]).toMatch(/^-s 192\.0\.2\.40:37000 shell for p in .* CLASSPATH=.* dev\.pan\.app\.shell\.ShellServer 10065 /);
    expect(calls.at(-1)).toBe('disconnect 192.0.2.40:37000');
    const again = [];
    await startShell(ok, { adb: 'adb', settleMs: 0, exec: async (a, args) => { again.push(args[0]); return exec(a, args); } });
    expect(again).not.toContain('pair');
  });

  it('stops at a failed pairing and says why in plain words', async () => {
    const r = await startShell({ ...ok, code: '123456', pair_port: 41000 }, { adb: 'adb', settleMs: 0, exec: async (_a, args) => ({ ok: false, out: args[0] === 'pair' ? 'Failed: Wrong password' : '' }) });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/pairing did not work/);
  });
});

describe('phone use through the shell on the hub route (board 1332)', () => {
  it('a tap, a key, typing and opening are acts that need his yes; reads are not', () => {
    for (const [a, args] of [['tap', { x: 5, y: 9 }], ['key', { code: 4 }], ['text', { text: 'γεια' }], ['start', { package: 'com.facebook.orca' }], ['scroll', { direction: 'down' }]]) {
      expect(checkAction(a, args).level, a).toBe('act');
    }
    for (const a of ['ui_read', 'screencap', 'apps', 'hidden_open', 'hidden_list']) expect(checkAction(a, {}).level, a).toBe('read');
  });

  it('refuses power and volume keys, bad links and closing his own screen', () => {
    expect(checkAction('key', { code: 26 }).error).toBeTruthy();
    expect(checkAction('key', { code: 24 }).error).toBeTruthy();
    expect(checkAction('start', { uri: 'http://a b' }).error).toBeTruthy();
    expect(checkAction('hidden_close', { display: 0 }).error).toBeTruthy();
    expect(checkAction('tap', { x: '1;reboot', y: 2 }).error).toBeTruthy();
  });
});

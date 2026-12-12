// ΠAN's own shell on Android (board 1233, the owner Dec 5 2026: "so that we can use it to control
// the Android devices as much as possible, just as we would use PowerShell or CMD to control
// Windows"). On a phone or car unit the app can start a small server of its own with the shell's
// rights (the way Shizuku does it: app_process started once over adb or wireless debugging, see
// docs/FEATURES.md "Android shell"). The hub never sends it a command line: only a named action
// from the list below, with arguments that must match their pattern, turned into an argument list
// here (and again on the device, which checks the same list). Nothing runs through a shell, so a
// value can never add a second command.
//
// Two levels. 'read' actions (dumpsys of a listed service, a setting, a property, the app list)
// run when the owner asks. 'act' actions (USB tethering, force-stop, install, putting a setting,
// granting ΠAN the secure settings permission) need a yes: the first ask returns what would be done,
// in plain words, and a yes id; the same action sent again with that yes id within YES_MS runs it.
// Pure but for the clock; tested in __tests__/android-shell.test.js.

export const YES_MS = 60_000;

const PKG = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const NS = /^(system|secure|global)$/;
const KEY = /^[a-zA-Z0-9_.:-]{1,80}$/;
const VALUE = /^[A-Za-z0-9_.:,/ @+-]{0,200}$/;
const PROP = /^[a-z0-9_.]{1,80}$/;
const APK = /^\/(data\/local\/tmp|sdcard\/Download|storage\/emulated\/0\/Download)\/[A-Za-z0-9._-]{1,80}\.apk$/;
// dumpsys services that only read state. 'package' takes a package name.
const DUMPSYS = ['battery', 'usb', 'connectivity', 'tethering', 'wifi', 'meminfo', 'cpuinfo', 'power', 'audio', 'bluetooth_manager', 'activity', 'package'];

const str = (v) => (v == null ? '' : String(v));

/**
 * The actions: level, a check of the arguments (returns an error text or ''), the argument list,
 * and the plain words read back before an 'act' runs. Same names and patterns as the app's
 * shell/ShellCommands.kt.
 */
export const ACTIONS = {
  dumpsys: {
    level: 'read',
    check: (a) => (!DUMPSYS.includes(str(a.service)) ? `service must be one of ${DUMPSYS.join(', ')}`
      : a.service === 'package' && !PKG.test(str(a.package)) ? 'package must be a package name'
      : a.service === 'activity' && a.section !== 'top' && a.section !== 'activities' ? "activity needs section 'top' or 'activities'" : ''),
    argv: (a) => a.service === 'package' ? ['dumpsys', 'package', a.package]
      : a.service === 'activity' ? ['dumpsys', 'activity', a.section] : ['dumpsys', a.service],
    say: (a) => `read ${a.service}`,
  },
  settings_get: {
    level: 'read',
    check: (a) => (!NS.test(str(a.namespace)) ? 'namespace must be system, secure or global' : !KEY.test(str(a.key)) ? 'bad key' : ''),
    argv: (a) => ['settings', 'get', a.namespace, a.key],
    say: (a) => `read the ${a.namespace} setting ${a.key}`,
  },
  getprop: {
    level: 'read',
    check: (a) => (!PROP.test(str(a.key)) ? 'bad property name' : ''),
    argv: (a) => ['getprop', a.key],
    say: (a) => `read the property ${a.key}`,
  },
  packages: {
    level: 'read',
    check: () => '',
    argv: () => ['pm', 'list', 'packages'],
    say: () => 'list the apps',
  },
  usb_tether: {
    level: 'act',
    // ncm on newer phones (the Pixel's USB tethering is NCM), rndis on older ones.
    check: (a) => (typeof a.on !== 'boolean' ? 'on must be true or false' : a.on && !['ncm', 'rndis'].includes(str(a.function || 'ncm')) ? 'function must be ncm or rndis' : ''),
    // Off: setFunctions with no function puts USB back to charging only.
    argv: (a) => (a.on ? ['svc', 'usb', 'setFunctions', str(a.function || 'ncm')] : ['svc', 'usb', 'setFunctions']),
    say: (a) => (a.on ? 'turn USB tethering on' : 'turn USB tethering off'),
  },
  force_stop: {
    level: 'act',
    check: (a) => (!PKG.test(str(a.package)) ? 'package must be a package name' : ''),
    argv: (a) => ['am', 'force-stop', a.package],
    say: (a) => `close the app ${a.package}`,
  },
  install: {
    level: 'act',
    check: (a) => (!APK.test(str(a.path)) ? 'path must be an .apk in /data/local/tmp or Download' : ''),
    argv: (a) => ['pm', 'install', '-r', a.path],
    say: (a) => `install ${a.path.split('/').pop()}`,
  },
  settings_put: {
    level: 'act',
    check: (a) => (!NS.test(str(a.namespace)) ? 'namespace must be system, secure or global' : !KEY.test(str(a.key)) ? 'bad key'
      : !VALUE.test(str(a.value)) ? 'value has characters that are not allowed' : ''),
    argv: (a) => ['settings', 'put', a.namespace, a.key, str(a.value)],
    say: (a) => `set the ${a.namespace} setting ${a.key} to "${str(a.value)}"`,
  },
  grant_secure_settings: {
    level: 'act',
    check: () => '',
    // The device runs its own copy of this (ShellCommands.kt) with its own package name: dev.pan.app
    // on debug builds, com.thepanproject.pan on the public release build. Only the action name and
    // arguments go to the device, never this list, so the hub names no package here.
    argv: () => ['pm', 'grant', '<this app>', 'android.permission.WRITE_SECURE_SETTINGS'],
    say: () => 'let ΠAN change secure settings (it needs this to start its shell again after a restart)',
  },
};

// ---- Using the phone through the shell (board 1332): read any screen, move and type, open apps,
// hidden screens of ΠAN's own. The device does these itself (shell/ShellCommands.kt); argv here is
// only what the hub shows. A tap or a key can do anything, so on this route they are 'act' (his
// yes); his smart model's phone tools (smart-tools.js) judge each tap and ask before a send.
const DISPLAY = (a) => (a.display == null || (Number.isInteger(+a.display) && +a.display >= 0 && +a.display <= 10000) ? '' : 'bad display');
const XY = (v) => Number.isInteger(+v) && +v >= 0 && +v <= 10000;
export const KEYS = [3, 4, 19, 20, 21, 22, 23, 61, 62, 66, 67, 111, 112, 122, 123, 84, 92, 93, 160];
const COMPONENT = /^[a-zA-Z][a-zA-Z0-9_.]*\/[a-zA-Z0-9_.$]+$/;
const URI = /^[a-zA-Z][a-zA-Z0-9+.-]{0,20}:[^\s"'`;|&<>]{1,400}$/;
const on = (a) => (a.display ? ` on hidden screen ${a.display}` : '');
Object.assign(ACTIONS, {
  ui_read: { level: 'read', check: DISPLAY, argv: (a) => ['(read the screen)', str(a.display || 0)], say: (a) => `read the screen${on(a)}` },
  screencap: { level: 'read', check: DISPLAY, argv: (a) => ['(picture of the screen)', str(a.display || 0)], say: (a) => `take a small picture of the screen${on(a)}` },
  apps: { level: 'read', check: () => '', argv: () => ['cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'], say: () => 'list the apps that open' },
  hidden_open: { level: 'read', check: () => '', argv: () => ['(make a hidden screen)'], say: () => 'make a hidden screen' },
  hidden_close: { level: 'read', check: (a) => (DISPLAY(a) || (!+a.display ? 'his own screen is never closed' : '')), argv: (a) => ['(close hidden screen)', str(a.display)], say: (a) => `close hidden screen ${a.display}` },
  hidden_list: { level: 'read', check: () => '', argv: () => ['(list hidden screens)'], say: () => 'list the hidden screens' },
  tap: { level: 'act', check: (a) => DISPLAY(a) || (XY(a.x) && XY(a.y) ? '' : 'tap needs x and y'), argv: (a) => ['input', '-d', str(a.display || 0), 'tap', str(a.x), str(a.y)], say: (a) => `tap at ${a.x}, ${a.y}${on(a)}` },
  swipe: {
    level: 'act',
    check: (a) => DISPLAY(a) || (['x1', 'y1', 'x2', 'y2'].every((k) => XY(a[k])) && (a.ms == null || (+a.ms >= 50 && +a.ms <= 5000)) ? '' : 'swipe needs x1, y1, x2, y2 and ms 50 to 5000'),
    argv: (a) => ['input', '-d', str(a.display || 0), 'swipe', str(a.x1), str(a.y1), str(a.x2), str(a.y2), str(a.ms ?? 300)],
    say: () => 'swipe on the screen',
  },
  scroll: { level: 'act', check: (a) => DISPLAY(a) || (['up', 'down'].includes(a.direction) ? '' : 'direction must be up or down'), argv: (a) => ['(scroll)', a.direction], say: (a) => `scroll ${a.direction}${on(a)}` },
  text: { level: 'act', check: (a) => DISPLAY(a) || (str(a.text).length >= 1 && str(a.text).length <= 2000 ? '' : 'text must be 1 to 2000 characters'), argv: (a) => ['(type)', str(a.text)], say: (a) => `type "${str(a.text).slice(0, 60)}"${on(a)}` },
  key: { level: 'act', check: (a) => DISPLAY(a) || (KEYS.includes(+a.code) ? '' : 'that key is not allowed'), argv: (a) => ['input', '-d', str(a.display || 0), 'keyevent', str(a.code)], say: (a) => `press key ${a.code}${on(a)}` },
  start: {
    level: 'act',
    check: (a) => DISPLAY(a) || (COMPONENT.test(str(a.component)) || (a.uri && URI.test(str(a.uri)) && (!a.package || PKG.test(str(a.package)))) || (!a.uri && PKG.test(str(a.package))) ? '' : 'start needs a package, a component or a link'),
    argv: (a) => ['am', 'start', ...(+a.display ? ['--display', str(a.display)] : []), ...(a.component ? ['-n', a.component] : a.uri ? ['-a', 'android.intent.action.VIEW', '-d', a.uri] : ['(launcher of)', a.package])],
    say: (a) => `open ${a.component || a.uri || a.package}${on(a)}`,
  },
});

/** An action checked: { level, argv, say } or { error }. Pure. */
export function checkAction(action, args = {}) {
  const a = ACTIONS[str(action)];
  if (!a) return { error: `unknown action; known: ${Object.keys(ACTIONS).join(', ')}` };
  const why = a.check(args || {});
  if (why) return { error: why };
  return { level: a.level, argv: a.argv(args || {}), say: a.say(args || {}) };
}

/**
 * The yes step for 'act' actions. ask(device, action, args) returns { yes_id, read_back } and keeps
 * it; take(yes_id, device, action, args) is true once, only for the same device, action and
 * arguments within YES_MS.
 */
export function createYes({ now = Date.now, ms = YES_MS } = {}) {
  const open = new Map();   // yes_id -> { device, sig, at }
  const sig = (device, action, args) => JSON.stringify([str(device), str(action), Object.keys(args || {}).sort().map((k) => [k, args[k]])]);
  const drop = () => { const t = now(); for (const [id, y] of open) if (t - y.at > ms) open.delete(id); };
  return {
    ask(device, action, args, say) {
      drop();
      const id = `yes-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      open.set(id, { device: str(device), sig: sig(device, action, args), at: now() });
      return { yes_id: id, read_back: `${say[0].toUpperCase()}${say.slice(1)}${device ? ` on ${device}` : ''}. Say yes to do it.` };
    },
    take(id, device, action, args) {
      drop();
      const y = open.get(str(id));
      if (!y || y.sig !== sig(device, action, args)) return false;
      open.delete(str(id));
      return true;
    },
  };
}

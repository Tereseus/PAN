// The in-app guide (service/public/guide, copied into the app at build time) names Settings pages
// as the app names them today (board 1366). Settings became five pages on Dec 5 (board 1238):
// ΠAN, This phone, Privacy, Mods, Updates and help. The guide still said Voice and sounds, This
// device and Updates and about, which no longer exist. Every "Settings, X, Y" path in the guide must
// start with a real page title (SettingsScreen.kt SETTINGS_PAGES) and every later step must be a
// label the app shows. Run with: node --test src/__tests__/guide-settings-names.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const guideDir = join(here, '..', '..', 'public', 'guide');
const appUi = join(here, '..', '..', '..', 'android', 'app', 'src', 'main', 'java', 'dev', 'pan', 'app');

const pages = readdirSync(guideDir).filter((f) => f.endsWith('.html'))
  .map((f) => ({ f, html: readFileSync(join(guideDir, f), 'utf8') }));

// The page titles, read from the app itself so the guide and the app cannot drift apart again.
const screen = readFileSync(join(appUi, 'ui', 'settings', 'SettingsScreen.kt'), 'utf8');
const titles = new Set([...screen.matchAll(/SettingsPage\("\w+", "([^"]+)"/g)].map((m) => m[1]));

// Every quoted string in the screens a Settings path goes through: labels, titles, slot names.
const sources = [
  ...readdirSync(join(appUi, 'ui', 'settings')).filter((f) => f.endsWith('.kt')).map((f) => join(appUi, 'ui', 'settings', f)),
  join(appUi, 'ui', 'main', 'MainScreen.kt'),          // What each device may use, on the Privacy page
  join(appUi, 'accessory', 'AccessoryHub.kt'),         // the accessory slots: Glasses, Car, ...
].map((p) => readFileSync(p, 'utf8')).join('\n');
const shown = (label) => sources.includes(`"${label}"`);

const UI = '<span class="ui">([^<]+)</span>';
// "Settings, A, B, C" and "Settings, then A"
function settingsPaths(html) {
  const out = [];
  const re = new RegExp(`<span class="ui">Settings</span>(?:, then |, )${UI}((?:, ${UI})*)`, 'g');
  for (const m of html.matchAll(re)) {
    const rest = [...(m[2] || '').matchAll(new RegExp(UI, 'g'))].map((x) => x[1]);
    out.push([m[1], ...rest]);
  }
  return out;
}

test('the app has the five Settings pages the guide is written for', () => {
  for (const t of ['ΠAN', 'This phone', 'Privacy', 'Mods', 'Updates and help']) assert.ok(titles.has(t), t);
});

test('no guide page names a Settings page that is gone', () => {
  for (const { f, html } of pages) {
    for (const old of ['Voice and sounds', 'This device', 'Updates and about', 'Test it on this computer']) {
      assert.ok(!html.includes(`<span class="ui">${old}</span>`), `${f} still says ${old}`);
    }
  }
});

test('every Settings path in the guide starts at a real page and goes through labels the app shows', () => {
  let n = 0;
  for (const { f, html } of pages) {
    for (const [page, ...steps] of settingsPaths(html)) {
      n++;
      assert.ok(titles.has(page), `${f}: Settings, ${page} is not a Settings page (${[...titles].join(', ')})`);
      for (const s of steps) assert.ok(shown(s), `${f}: Settings, ${page}, ... ${s} is not a label in the app`);
    }
  }
  assert.ok(n >= 10, `found only ${n} Settings paths: the pattern no longer matches the guide`);
});

test('the path reader takes the forms the guide uses', () => {
  const s = (x) => `<span class="ui">${x}</span>`;
  assert.deepEqual(settingsPaths(`Go to ${s('Settings')}, ${s('This phone')}, ${s('Personality')}.`), [['This phone', 'Personality']]);
  assert.deepEqual(settingsPaths(`Open ${s('Settings')}, then ${s('ΠAN')}.`), [['ΠAN']]);
  assert.deepEqual(settingsPaths(`in ${s('Settings')}, ${s('This phone')}, ${s('Accessories')}, under ${s('Car')}.`), [['This phone', 'Accessories']]);
  assert.deepEqual(settingsPaths(`${s('Send a report')}, in ${s('Settings')}, sends`), []);
});

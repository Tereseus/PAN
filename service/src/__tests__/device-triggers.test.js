import { describe, it, expect, beforeEach } from 'vitest';
import { TRIGGER_KINDS, isTriggerKind, noteTrigger, recentTriggers, triggerLine, keepScreenshot, lastScreenshot,
  screenshotForLook, judgeSensitive, sensitivePrompt, screenshotReady, SCREENSHOT_FRESH_MS, _resetTriggers } from '../device-triggers.js';
import { namesCamera, asksForCamera } from '../camera-ask.js';
import { withSource, sourceAnswer, sourceName } from '../looks.js';
import { photoPrompt } from '../photo-smart.js';

const NOW = 1_800_000_000_000;

describe('device triggers (board 1262)', () => {
  beforeEach(() => _resetTriggers());

  it('only the listed kinds are taken', () => {
    expect(isTriggerKind('screenshot')).toBe(true);
    expect(isTriggerKind('app_opened')).toBe(true);
    expect(isTriggerKind('location')).toBe(false);
    expect(isTriggerKind('')).toBe(false);
    expect(isTriggerKind('__proto__')).toBe(false);
    expect(noteTrigger({ kind: 'made_up' }, NOW)).toBeNull();
    expect(TRIGGER_KINDS.screenshot.image).toBe(true);
  });

  it('a trigger keeps the device time, unless it is from the future', () => {
    expect(noteTrigger({ kind: 'screenshot', at: NOW - 5000 }, NOW).at).toBe(NOW - 5000);
    expect(noteTrigger({ kind: 'screenshot', at: NOW + 3_600_000 }, NOW).at).toBe(NOW);
    expect(noteTrigger({ kind: 'screenshot', at: 'x' }, NOW).at).toBe(NOW);
  });

  it('the situation says only that he took a screenshot, and how long ago', () => {
    noteTrigger({ kind: 'screenshot', at: NOW - 40_000, device: 'pixel' }, NOW);
    noteTrigger({ kind: 'app_opened', at: NOW - 5_000 }, NOW);
    expect(triggerLine(NOW)).toBe('he took a screenshot on his phone 40 s ago');
    expect(recentTriggers(NOW).map((t) => t.kind)).toEqual(['app_opened', 'screenshot']);
    // Gone after ten minutes.
    expect(triggerLine(NOW + 11 * 60_000)).toBe('');
  });

  it('a fresh screenshot newer than the last camera photo is what a look uses', () => {
    const shot = { at: NOW - 30_000, image_base64: 'abc' };
    expect(screenshotForLook(shot, { now: NOW, lastCameraAt: 0 })).toBe(true);
    expect(screenshotForLook(shot, { now: NOW, lastCameraAt: NOW - 10_000 })).toBe(false);   // a photo since
    expect(screenshotForLook(shot, { now: NOW + SCREENSHOT_FRESH_MS, lastCameraAt: 0 })).toBe(false);   // too old
    expect(screenshotForLook(shot, { now: NOW, namedCamera: true })).toBe(false);
    expect(screenshotForLook(null, { now: NOW })).toBe(false);
  });

  it('a line that names the camera takes a photo; "what is that" does not name it', () => {
    expect(namesCamera('take a picture')).toBe(true);
    expect(namesCamera('look through my phone\'s camera')).toBe(true);
    expect(namesCamera('what is that')).toBe(false);
    expect(namesCamera('what am I looking at')).toBe(false);
    expect(asksForCamera('what is that')).toBe(true);
  });

  it('the newest screenshot is kept for a while', () => {
    keepScreenshot({ at: NOW - 60_000, image_base64: 'abc', file: 'screenshot-1.jpg' });
    expect(lastScreenshot(15 * 60_000, NOW).file).toBe('screenshot-1.jpg');
    expect(lastScreenshot(15 * 60_000, NOW + 20 * 60_000)).toBeNull();
  });
});

describe('a screenshot with money or identity details stays on the hub', () => {
  // The hub's own model, asked two ways: a clear "no" and a clear "none" both, or it stays home.
  const answers = (yesNo, kind) => async (p) => (/one word: yes or no/.test(p) ? yesNo : kind);
  it('the model\'s no and none let it out; yes, a kind, anything else or an error keeps it home', async () => {
    expect(await judgeSensitive('a weather app showing sunny skies', answers('No', 'None.'))).toBe(false);
    expect(await judgeSensitive('a banking app with a balance', answers('Yes.', 'bank'))).toBe(true);
    // The yes/no slipped (it did on the hub, Dec 5): the kind question still keeps it home.
    expect(await judgeSensitive('a bank card with a balance', answers('no', 'card'))).toBe(true);
    expect(await judgeSensitive('a chat', answers('maybe', 'none'))).toBe(true);
    expect(await judgeSensitive('a chat', answers('no', ''))).toBe(true);
    expect(await judgeSensitive('a chat', async () => { throw new Error('down'); })).toBe(true);
    expect(await judgeSensitive('', async () => 'no')).toBe(true);
  });
  it('a card or key format in the description keeps it home without asking', async () => {
    let asked = false;
    expect(await judgeSensitive('a card reading 4111 1111 1111 1111', async () => { asked = true; return 'no'; })).toBe(true);
    expect(asked).toBe(false);
  });
  it('the question carries the description', () => {
    expect(sensitivePrompt('a "quoted" app')).toContain("a 'quoted' app");
  });
  it('a read that has not finished is not taken as safe', async () => {
    const shot = { sensitive: null, ready: new Promise(() => {}) };
    expect(await screenshotReady(shot, 20)).toBe(false);
    const done = { sensitive: false, ready: Promise.resolve() };
    expect(await screenshotReady(done, 20)).toBe(true);
  });
});

describe('a look at a screenshot says so', () => {
  it('the answer opens with the screenshot and its age', () => {
    expect(withSource("You're looking at a map.", 'screenshot', 40_000)).toBe("From your screenshot 40 seconds ago: You're looking at a map.");
    expect(withSource('From your screenshot a few seconds ago: x', 'screenshot', 0)).toBe('From your screenshot a few seconds ago: x');
    expect(sourceName({ source: 'screenshot' })).toBe('your screenshot');
  });
  it('"which camera did you use?" after a screenshot look: none, the screenshot', () => {
    const look = { source: 'screenshot', said: 'a map', description: 'a map of a city', at: NOW - 60_000 };
    expect(sourceAnswer('which camera did you use?', { look, now: NOW })).toBe("I didn't use a camera. I looked at the screenshot you took 60 seconds ago.");
    expect(sourceAnswer('how did you know that', { look, now: NOW })).toMatch(/screenshot/);
  });
  it('after a hub restart the history still says it was a screenshot', () => {
    const history = 'User: what is that\nPAN: From your screenshot a few seconds ago: a map of a city.';
    expect(sourceAnswer('which camera was that?', { history, now: NOW })).toMatch(/screenshot/);
  });
  it('his smart model is told it is a screenshot', () => {
    expect(photoPrompt('what is this', 'screenshot')).toMatch(/screenshot of his phone's screen/);
    expect(photoPrompt('what is this')).toMatch(/photo with his phone camera/);
  });
});

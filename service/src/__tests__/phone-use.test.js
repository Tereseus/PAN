// Board 1326: his smart model uses his phone's apps. Moves go ahead; a send, buy, pay, book, post or
// delete is held for his yes with ΠAN's own question. A fake phone answers the hub's commands the way
// PanAccessibilityService does.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../phone-use.js', async (orig) => {
  const real = await orig();
  // The embedder is not here: the commit reading is the bench's job (evals/commit). Made up here:
  // "Send" and "Pay" commit, the rest are moves.
  return { ...real, isCommit: vi.fn(async (el) => !!el.checkable || /^(send|pay)/i.test(String(el.text || ''))) };
});

import { commitFromScores, findElement, commitQuestion, screenForModel, phoneFromScores, deviceFromScores } from '../phone-use.js';
import { screenControl, screenResult } from '../screen-bridge.js';
import { turnRecord, grantSearch } from '../memory-tool.js';
import { runTool, runHeld, heldAct, readBackAsked, dropHeld } from '../smart-tools.js';

const text = (r) => r.content[0].text;
const his = (over = {}) => turnRecord({ turn_id: `t-${Math.random()}`, device_id: 'phone-pixel-9', source: 'phone-pixel-9', voice_his: true, ...over }, over.line || 'message Marco on Messenger');

const CHAT = { ok: true, app: 'Messenger', package: 'com.facebook.orca', text: 'Marco\nType a message',
  elements: [
    { text: 'Marco', clickable: true, x: 100, y: 200 },
    { text: 'Type a message', editable: true, clickable: true, x: 300, y: 1800 },
    { text: 'Send', clickable: true, x: 1000, y: 1800 },
    { text: 'Payments', clickable: true, x: 50, y: 50 },
  ] };

// A fake phone: polls the hub's queue and answers each command; every command is kept.
function fakePhone(screen = CHAT, device = 'pixel-9') {
  const got = [];
  const timer = setInterval(() => {
    for (const c of screenControl.poll(device, 'Pixel 9')) {
      got.push(c);
      const res = c.action === 'read_screen' ? screen
        : c.action === 'open_app' ? (c.app === 'Uber' ? { ok: false, error: 'No app called "Uber" on this phone.', apps: ['Maps', 'Messenger'] } : { ok: true, app: 'Messenger', package: 'com.facebook.orca' })
        : { ok: true };
      setTimeout(() => screenResult(c.id, res), 5);
    }
  }, 10);
  screenControl.poll(device, 'Pixel 9');
  return { got, stop: () => clearInterval(timer) };
}

let phone;
afterEach(() => { phone?.stop(); phone = null; dropHeld('phone-pixel-9'); });

describe('the commit check (pure)', () => {
  it('a plain move only when move leads commit by the bar; unread counts as a commit', () => {
    expect(commitFromScores([{ cls: 'move', s: 0.6 }, { cls: 'commit', s: 0.55 }])).toBe(false);
    expect(commitFromScores([{ cls: 'move', s: 0.56 }, { cls: 'commit', s: 0.55 }])).toBe(true);
    expect(commitFromScores([{ cls: 'commit', s: 0.7 }, { cls: 'move', s: 0.5 }])).toBe(true);
    expect(commitFromScores(null)).toBe(true);
    expect(commitFromScores([{ cls: 'move', s: 0.9 }])).toBe(true);
  });
  it('a phone ask: phone within the lead of other is enough; unread is not one', () => {
    expect(phoneFromScores([{ cls: 'phone', s: 0.50 }, { cls: 'other', s: 0.52 }])).toBe(true);
    expect(phoneFromScores([{ cls: 'phone', s: 0.50 }, { cls: 'other', s: 0.54 }])).toBe(false);
    expect(phoneFromScores(null)).toBe(false);
  });
  it('a computer ask needs a clear lead over other; with both in, the higher device wins', () => {
    expect(deviceFromScores([{ cls: 'phone', s: 0.40 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.53 }])).toBe('computer');
    expect(deviceFromScores([{ cls: 'phone', s: 0.40 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.51 }])).toBe(null);
    expect(deviceFromScores([{ cls: 'phone', s: 0.68 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.71 }])).toBe('computer');
    expect(deviceFromScores([{ cls: 'phone', s: 0.72 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.71 }])).toBe('phone');
    expect(deviceFromScores([{ cls: 'phone', s: 0.72 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.71 }])).toBe('phone');
    expect(phoneFromScores([{ cls: 'phone', s: 0.68 }, { cls: 'other', s: 0.50 }, { cls: 'computer', s: 0.71 }])).toBe(false);
    expect(deviceFromScores([{ cls: 'phone', s: 0.5 }])).toBe(null);
  });
  it('an element is found exactly first, then by the one label holding it', () => {
    expect(findElement(CHAT.elements, 'send').el.x).toBe(1000);
    expect(findElement(CHAT.elements, 'Pay').el.text).toBe('Payments');
    expect(findElement(CHAT.elements, 'Delete').problem).toMatch(/Nothing called/);
    expect(findElement([{ text: 'Send' }, { text: 'Send' }], 'Send').problem).toMatch(/More than one/);
  });
  it('the question is built by code and stays short enough to check by ear', () => {
    expect(commitQuestion({ label: 'Send', app: 'Messenger', typed: 'hey Marco are we still on for Friday?' }))
      .toBe('Shall I tap "Send" in Messenger to send "hey Marco are we still on for Friday?"?');
    expect(commitQuestion({ label: 'Pay now', app: 'Uber' })).toBe('Shall I tap "Pay now" in Uber?');
    expect(commitQuestion({ label: 'Send', app: 'Messenger', typed: 'word '.repeat(80) }).length).toBeLessThanOrEqual(220);
  });
  it('the model gets labels, not coordinates', () => {
    const v = screenForModel(CHAT);
    expect(v.app).toBe('Messenger');
    expect(v.elements[1]).toEqual({ label: 'Type a message', field: true });
    expect(JSON.stringify(v)).not.toMatch(/"x":/);
  });
});

describe('the phone tools (board 1326)', () => {
  it('with neither the shell nor screen control on his phone, it says so plainly', async () => {
    const r = await runTool('phone_read', { key: grantSearch(Date.now(), 60_000, his({ device_id: 'phone-pixel-77', source: 'phone-pixel-77' })) });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/shell is not running|runs on/);
  });
  it('reads the screen, and the screen counts as outside text for the turn', async () => {
    phone = fakePhone();
    const rec = his();
    const r = await runTool('phone_read', { key: grantSearch(Date.now(), 60_000, rec) });
    expect(JSON.parse(text(r)).app).toBe('Messenger');
    expect(rec.outside).toBe(true);
    expect(rec.outsideFrom).toContain('screen');
  });
  it('opens an app; one that is not there lists what is', async () => {
    phone = fakePhone();
    const k = grantSearch(Date.now(), 60_000, his());
    expect(JSON.parse(text(await runTool('phone_open', { key: k, app: 'Messenger' }))).opened).toBe('Messenger');
    const no = await runTool('phone_open', { key: k, app: 'Uber' });
    expect(no.isError).toBe(true);
    expect(text(no)).toMatch(/Apps on it: Maps, Messenger/);
  });
  it('moves go ahead after the screen was read (outside text does not stop a move)', async () => {
    phone = fakePhone();
    const rec = his();
    const k = grantSearch(Date.now(), 60_000, rec);
    await runTool('phone_read', { key: k });
    const r = await runTool('phone_tap', { key: k, label: 'Marco' });
    expect(r.isError).toBeFalsy();
    expect(phone.got.find((c) => c.action === 'tap')).toMatchObject({ x: 100, y: 200 });
    const t = await runTool('phone_type', { key: k, text: 'hey Marco are we still on for Friday?', field: 'Type a message' });
    expect(text(t)).toMatch(/Nothing is sent/);
    expect(phone.got.some((c) => c.action === 'press_enter')).toBe(false);
  });
  it('a send button is never a plain tap', async () => {
    phone = fakePhone();
    const r = await runTool('phone_tap', { key: grantSearch(Date.now(), 60_000, his()), label: 'Send' });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/phone_commit/);
    expect(phone.got.some((c) => c.action === 'tap')).toBe(false);
  });
  it('a commit is held, ΠAN asks the exact question, and it is tapped only on his yes', async () => {
    phone = fakePhone();
    const rec = his({ turn_id: 'turn-commit' });
    const k = grantSearch(Date.now(), 60_000, rec);
    await runTool('phone_type', { key: k, text: 'hey Marco are we still on for Friday?', field: 'Type a message' });
    const r = await runTool('phone_commit', { key: k, label: 'Send' });
    expect(text(r)).toMatch(/needs his yes/);
    expect(phone.got.some((c) => c.action === 'tap')).toBe(false);
    const q = 'Shall I tap "Send" in Messenger to send "hey Marco are we still on for Friday?"?';
    expect(heldAct('phone-pixel-9')).toMatchObject({ name: 'phone_commit', q });
    expect(heldAct('phone-pixel-9').said).toBeFalsy();   // not asked yet: nothing he says answers it
    expect(readBackAsked('turn-commit')).toBe(q);
    expect(heldAct('phone-pixel-9').said).toBe(true);
    // His yes, on the next turn.
    const yes = his({ line: 'yes' });
    const done = await runHeld('phone-pixel-9', yes);
    expect(done.isError).toBeFalsy();
    expect(phone.got.filter((c) => c.action === 'tap')).toEqual([expect.objectContaining({ x: 1000, y: 1800 })]);
    expect(heldAct('phone-pixel-9')).toBe(null);
  });
  it('a yes after the phone moved to another app does nothing', async () => {
    phone = fakePhone({ ...CHAT, app: 'Uber', package: 'com.ubercab' });
    const yes = his({ line: 'yes' });
    const r = await runHeld('phone-pixel-9', yes, { name: 'phone_commit', args: { label: 'Send', app: 'Messenger' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/in Uber now/);
    expect(phone.got.some((c) => c.action === 'tap')).toBe(false);
  });
  it('another voice moves nothing and commits nothing', async () => {
    phone = fakePhone();
    const k = grantSearch(Date.now(), 60_000, his({ voice_his: false }));
    expect(text(await runTool('phone_open', { key: k, app: 'Messenger' }))).toMatch(/not your voice/);
    expect(text(await runTool('phone_commit', { key: k, label: 'Send' }))).toMatch(/not your voice/);
    expect(phone.got.length).toBe(0);
  });
  it('a test turn asks nothing and taps nothing', async () => {
    phone = fakePhone();
    const rec = his(); rec.bench = true;
    const r = await runTool('phone_commit', { key: grantSearch(Date.now(), 60_000, rec), label: 'Send' });
    expect(text(r)).toMatch(/Test turn: would ask him "Shall I tap "Send" in Messenger\?"/);
    expect(heldAct('phone-pixel-9')).toBe(null);
    expect(phone.got.some((c) => c.action === 'tap')).toBe(false);
  });
});

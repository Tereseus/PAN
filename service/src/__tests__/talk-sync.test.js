import { describe, it, expect, beforeEach } from 'vitest';
import { currentTalk, talkFor, talkSince, noteTalkTurn, deviceLabel, forgetTalkTurns, _useStore, _reset, TALK_GAP_MS } from '../talk-sync.js';

const MIN = 60_000;
const t = (id, at, device = 'pixel-10-pro', o = {}) => ({ id, at, device, from: device, turn: `t${id}`, his: `line ${id}`, said: `reply ${id}`, ...o });

describe('talk-sync currentTalk', () => {
  it('is the turns after the last half hour of quiet', () => {
    const now = 100 * MIN;
    const turns = [t(1, 10 * MIN), t(2, 50 * MIN), t(3, 70 * MIN, 'car'), t(4, 95 * MIN)];
    expect(currentTalk(turns, now).map((x) => x.id)).toEqual([2, 3, 4]);
  });
  it('is over when the newest turn is half an hour old', () => {
    expect(currentTalk([t(1, 0)], TALK_GAP_MS + 1)).toEqual([]);
  });
  it('runs across devices: a car turn and a phone turn are one talk', () => {
    const now = 20 * MIN;
    const turns = [t(1, 1 * MIN, 'pixel-10-pro'), t(2, 5 * MIN, 'trinket-for-arm64'), t(3, 19 * MIN, 'pixel-10-pro')];
    expect(currentTalk(turns, now)).toHaveLength(3);
  });
});

describe('talk-sync talkFor', () => {
  const now = 20 * MIN;
  const turns = [t(1, 1 * MIN, 'pixel-10-pro'), t(2, 5 * MIN, 'trinket-for-arm64'), t(3, 19 * MIN, 'pixel-10-pro')];
  it('gives what the device has not seen, its own marked', () => {
    const r = talkFor(turns, { since: 1, device: 'trinket-for-arm64', now });
    expect(r.cursor).toBe(3);
    expect(r.turns.map((x) => [x.id, x.own])).toEqual([[2, true], [3, false]]);
  });
  it('the cursor moves on even when the talk is over', () => {
    const r = talkFor(turns, { since: 0, device: 'x', now: 120 * MIN });
    expect(r).toEqual({ cursor: 3, turns: [] });
  });
  it('never sends the device more than 40 turns', () => {
    const many = Array.from({ length: 60 }, (_, i) => t(i + 1, i * 1000));
    expect(talkFor(many, { since: 0, now: 60_000 }).turns).toHaveLength(40);
  });
});

describe('talk-sync deviceLabel', () => {
  it('names a car screen "the car" and a phone by its model', () => {
    expect(deviceLabel('trinket-for-arm64', { car: true })).toBe('the car');
    expect(deviceLabel('pixel-10-pro')).toBe('Pixel 10 Pro');
    expect(deviceLabel('person3-abc')).toBe('your other device');
  });
});

describe('talk-sync noteTalkTurn and talkSince', () => {
  beforeEach(() => { _useStore(null); _reset(); });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  it('a turn noted on one device reaches another device of the same person', async () => {
    noteTalkTurn({ person: 1, device: 'trinket-for-arm64', from: 'car', turn: 'a', his: 'what is the tallest mountain', said: 'It is Everest.' });
    await settle();
    const r = talkSince({ person: 1, since: 0, device: 'pixel-10-pro' });
    expect(r.turns).toHaveLength(1);
    expect(r.turns[0]).toMatchObject({ his: 'what is the tallest mountain', said: 'It is Everest.', from: 'car', own: false });
  });
  it('a joined turn takes the one it replaces out: its unsaid answer is not filled in later (board 1376)', async () => {
    noteTalkTurn({ person: 1, device: 'pixel-10-pro', turn: 'first', his: 'when the rain stops', said: 'It should stop soon.' });
    noteTalkTurn({ person: 1, device: 'pixel-10-pro', turn: 'joined', his: 'when the rain stops I will go for a long walk', said: 'Good plan.' });
    await settle();
    expect(forgetTalkTurns(['first'])).toBe(1);
    const r = talkSince({ person: 1, since: 0, device: 'pixel-10-pro' });
    expect(r.turns.map((x) => x.turn)).toEqual(['joined']);
  });
  it('a person sees only their own talk', async () => {
    noteTalkTurn({ person: 1, device: 'pixel-10-pro', turn: 'a', his: 'owner line' });
    noteTalkTurn({ person: 3, device: 'person3-x', turn: 'b', his: 'their line' });
    await settle();
    expect(talkSince({ person: 3, since: 0, device: 'person3-y' }).turns.map((x) => x.his)).toEqual(['their line']);
    expect(talkSince({ person: 1, since: 0, device: 'pixel-10-pro' }).turns.map((x) => x.his)).toEqual(['owner line']);
  });
  it('keeps nothing without his words or a device', async () => {
    noteTalkTurn({ person: 1, device: 'pixel-10-pro', his: '  ' });
    noteTalkTurn({ person: 1, his: 'no device' });
    await settle();
    expect(talkSince({ person: 1, since: 0 }).turns).toEqual([]);
  });
  it('writes to the store it is given', async () => {
    const rows = [];
    _useStore({ run: () => {}, all: () => rows, insert: (sql, p) => { rows.push(p); return rows.length + 100; } });
    noteTalkTurn({ person: 1, device: 'pixel-10-pro', turn: 'a', his: 'hello', said: 'Hi.' });
    await settle();
    expect(rows).toHaveLength(1);
    expect(talkSince({ person: 1, since: 0 }).turns[0].id).toBe(101);
  });
});

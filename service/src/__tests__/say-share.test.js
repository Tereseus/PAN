import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readSituation, shareFor, againHow, sentencesOf, shareLine, readOffer, SHARE } from '../intuition/say-share.js';
import { againFromScores, againFrom, lastHistoryLine, lastSaid, noteReply, rememberTurn, noteTurnRest, AGAIN_BAR } from '../say-again.js';

// The router is loaded against an empty data folder, never the real one.
let plainAsReply;
beforeAll(async () => {
  process.env.PAN_DATA_DIR = mkdtempSync(join(tmpdir(), 'pan-say-share-'));
  process.env.PAN_DEV = '1';
  ({ plainAsReply } = await import('../router.js'));
}, 60_000);

const NOW = 1_000_000_000;
const snap = (kind, age = 0) => ({ as_of: NOW - age, signals: { where_kind: kind } });

describe('say-share: the situation', () => {
  it('the car from the turn itself: car mode or speed', () => {
    expect(readSituation({ sensors: { car: true }, can_report: true }, { now: NOW }).place).toBe('car');
    expect(readSituation({ sensors: { phone: { gps: { speed: 15 } } } }, { now: NOW }).place).toBe('car');   // 54 km/h
    expect(readSituation({ sensors: { phone: { gps: { speed: 1 } } } }, { now: NOW }).place).toBe(null);
  });
  it("Intuition's where only when fresh, and never for a bench device", () => {
    expect(readSituation({ device_id: 'p' }, { snapshot: snap('computer'), now: NOW }).place).toBe('computer');
    expect(readSituation({ device_id: 'p' }, { snapshot: snap('computer', 10 * 60_000), now: NOW }).place).toBe(null);
    expect(readSituation({ device_id: 'x-bench' }, { snapshot: snap('computer'), overheard: 5, now: NOW })).toMatchObject({ place: null, others: false });
  });
  it('in the car the screen cannot be read', () => {
    const s = readSituation({ sensors: { car: true }, can_report: true }, { now: NOW });
    expect(s.screen).toBe(false);
  });
});

describe('say-share: how much is said', () => {
  it('varies with the situation, never one number', () => {
    const car = shareFor({ place: 'car' }, { canShow: true });
    const phone = shareFor({ place: 'phone', screen: true });
    const desk = shareFor({ place: 'computer', screen: true });
    const deskCompany = shareFor({ place: 'computer', screen: true, others: true });
    const noScreen = shareFor({ place: 'phone', screen: false });
    expect(car).toMatchObject({ sentences: SHARE.car, rest: 'screen' });
    expect(phone.sentences).toBe(SHARE.screen);
    expect(desk.sentences).toBeLessThan(phone.sentences);
    expect(deskCompany.sentences).toBeLessThan(desk.sentences);
    expect(noScreen).toMatchObject({ sentences: SHARE.noScreen, rest: 'none' });
    expect(shareFor({ place: 'computer', screen: true, others: true, busy: true }).sentences).toBe(SHARE.least);
    expect(shareFor({ place: 'computer', screen: false, others: true, busy: true }).sentences).toBe(SHARE.leastNoScreen);
  });
  it('the prompt line follows the situation', () => {
    expect(shareLine({ place: 'car' })).toMatch(/driving/);
    expect(shareLine({ place: 'computer', screen: true })).toMatch(/computer/);
    expect(shareLine({ place: 'phone' })).toBe('');
  });
  it('sentences are split at their ends', () => {
    expect(sentencesOf('One. Two? Three! four')).toEqual(['One.', 'Two?', 'Three!', 'four']);
    expect(sentencesOf('はい。いいえ。')).toEqual(['はい。', 'いいえ。']);
  });
  it('the judge says none unless it writes a few words', () => {
    expect(readOffer('NONE')).toBe('');
    expect(readOffer('None.')).toBe('');
    expect(readOffer('')).toBe('');
    expect(readOffer('There is one more step that matters, want it?')).toBe('There is one more step that matters, want it?');
    expect(readOffer('word '.repeat(20))).toBe('');
  });
});

describe('say-share: how a repeat is said', () => {
  const long = 'One thing. Two things. Three things. Four things. Five things.';
  it('the same words he heard by default', () => {
    expect(againHow({ text: 'It is ten.', spoken: 'It is ten.' }, { place: 'phone', screen: true })).toMatchObject({ how: 'same', say: 'It is ten.' });
  });
  it('only the part that was spoken when the rest is on a screen he can read', () => {
    const last = { text: long, spoken: 'One thing. Two things.', shown: true };
    expect(againHow(last, { place: 'computer', screen: true })).toMatchObject({ how: 'part', say: 'One thing. Two things.' });
  });
  it('in the car, more of what went to the screen', () => {
    const last = { text: long, spoken: 'One thing. Two things.', shown: true };
    const sit = { place: 'car', screen: false };
    expect(againHow(last, sit, shareFor(sit)).say).toBe(long);
  });
  it('a long reply heard in the car, asked again at the desk: the first part, the whole on the screen', () => {
    const sit = { place: 'computer', screen: true };
    const x = againHow({ text: long, spoken: long }, sit, shareFor(sit));
    expect(x.how).toBe('part');
    expect(sentencesOf(x.say).length).toBe(shareFor(sit).sentences);
    expect(x.show).toBe(long);
  });
  it('asked again after a repeat: more simply', () => {
    expect(againHow({ text: 'It is ten.', spoken: 'It is ten.', again: 1 }, { screen: true }).how).toBe('simpler');
  });
});

describe('say-again: by meaning and what was said', () => {
  it('a repeat only when again leads everything else by the bar', () => {
    expect(againFromScores([{ cls: 'again', s: 0.80 }, { cls: 'other', s: 0.80 - AGAIN_BAR - 0.001 }])).toBe(true);
    expect(againFromScores([{ cls: 'again', s: 0.80 }, { cls: 'other', s: 0.79 }])).toBe(false);
    expect(againFromScores([{ cls: 'other', s: 0.9 }])).toBe(false);
    expect(againFromScores(null)).toBe(false);
  });
  const long = 'The first part of a long answer. '.repeat(10).trim();
  it("the hub's whole copy when the phone's line is its start (cut at 200)", () => {
    expect(againFrom({ text: long, spoken: long, at: 1 }, long.slice(0, 200)).text).toBe(long);
  });
  it("the phone's line when the phone said something the hub did not", () => {
    expect(againFrom({ text: 'An older hub reply.', spoken: 'An older hub reply.', at: 1 }, 'It is 10:40.').text).toBe('It is 10:40.');
  });
  it('a late answer said last wins', () => {
    expect(againFrom({ text: 'About what you asked before: 42.', spoken: 'About what you asked before: 42.', at: 1, late: true }, 'Something else.').text).toBe('About what you asked before: 42.');
    expect(againFrom(null, null)).toBe(null);
  });
  it("the talk's last PAN line, without the phone's timing and without late answers added at the end", () => {
    const h = 'User: what time is it\nPAN: It is ten. (240ms local)\nPAN (what the photo showed): a cup\nPAN: About what you asked before: 42.';
    expect(lastHistoryLine(h, ['About what you asked before: 42.'])).toBe('It is ten.');
    expect(lastHistoryLine(h)).toBe('About what you asked before: 42.');
    expect(lastHistoryLine('User: hi')).toBe(null);
  });
  it('a turn keeps the whole reply and what was spoken of it', () => {
    const d = `t-${Math.random()}`;
    noteTurnRest('turn-1', { spoken: 'One. Two.', rest: 'Three. Four.', shown: true });
    rememberTurn(d, 'turn-1', { intent: 'query', response: 'One. Two.' });
    const x = lastSaid(d, 'PAN: One. Two.');
    expect(x).toMatchObject({ text: 'One. Two. Three. Four.', spoken: 'One. Two.', shown: true });
  });
  it('quiet turns and repeats keep nothing new', () => {
    const d = `t-${Math.random()}`;
    noteReply(d, 'First.', { now: Date.now() });
    rememberTurn(d, 'turn-2', { intent: 'ambient', response: '' });
    rememberTurn(d, 'turn-3', { intent: 'query', response: 'First.', said_again: true });
    expect(lastSaid(d, '').text).toBe('First.');
  });
});

describe('plainAsReply with the share', () => {
  async function* pieces(...parts) { for (const p of parts) yield p; }
  it('says the share, hands the rest to onCut and says its few words', async () => {
    let seen = null;
    const share = { restMs: 1000, onCut: async (x) => { seen = x; return 'One more thing is on your screen.'; } };
    let out = '';
    for await (const c of plainAsReply(pieces('The first sentence is long enough. ', 'The second one is long too. ', 'A third sentence goes here now. ', 'And a fourth one ends it.'), 2, null, share)) out += c;
    const j = JSON.parse(out);
    expect(j.response).toBe('The first sentence is long enough. The second one is long too. One more thing is on your screen.');
    expect(seen).toMatchObject({ spoken: 'The first sentence is long enough. The second one is long too.', rest: 'A third sentence goes here now. And a fourth one ends it.' });
  });
  it('a first sentence of a word or two is not the whole spoken reply (report 117)', async () => {
    let seen = null;
    let out = '';
    for await (const c of plainAsReply(pieces('Got it. ', 'The first sentence is long enough. ', 'The second one is long too.'), 1, null, { onCut: async (x) => { seen = x; return ''; } })) out += c;
    expect(JSON.parse(out).response).toBe('Got it. The first sentence is long enough.');
    expect(seen.rest).toBe('The second one is long too.');
  });
  it('a reply within the share is said whole and onCut is not asked', async () => {
    let asked = false;
    let out = '';
    for await (const c of plainAsReply(pieces('The first sentence is long enough. ', 'The second one is long too.'), 3, null, { onCut: async () => { asked = true; return ''; } })) out += c;
    expect(JSON.parse(out).response).toBe('The first sentence is long enough. The second one is long too.');
    expect(asked).toBe(false);
  });
  it('the line said before a search does not take one of the sentences (report 187)', async () => {
    const GAP = '\u2063';
    let seen = null;
    let out = '';
    for await (const c of plainAsReply(pieces('Let me check where the talks stand now.', ` ${GAP}`, "That's partly true. ", 'Boris Johnson did urge them to keep fighting. ', 'But the front has moved since then. ', 'And both armies are tired now.'), 3, null, { onCut: async (x) => { seen = x; return ''; } })) out += c;
    const r = JSON.parse(out).response;
    expect(r).toBe("Let me check where the talks stand now. That's partly true. Boris Johnson did urge them to keep fighting. But the front has moved since then.");
    expect(r.includes(GAP)).toBe(false);
    expect(seen.rest).toBe('And both armies are tired now.');
    expect(seen.spoken.includes(GAP)).toBe(false);
  });
  it('two searches and a screen report after the third sentence: all three are said (report 190)', async () => {
    const GAP = '\u2063';
    let out = '';
    for await (const c of plainAsReply(pieces('Let me check what small ones exist now.', ` ${GAP}`, ` ${GAP}`, 'Not all giants: going by model pages, Liquid has a small voice model that runs without a graphics card. ', "It takes turns, though, and a shrunken Moshi needs about 5 gigs but isn't very smart. ", 'My bet is small listening, thinking and speaking models, all streaming together on your hub.', '\n\n[SHOW]\n- a\n- b'), 3, () => {}, { onCut: async () => '' })) out += c;
    const r = JSON.parse(out).response;
    expect(r.endsWith('all streaming together on your hub.')).toBe(true);
  });
  it('with no search the count is as before', async () => {
    let out = '';
    for await (const c of plainAsReply(pieces('Let me check where the talks stand now. ', "That's partly true. ", 'Boris Johnson did urge them to keep fighting. ', 'But the front has moved since then.'), 3, null, { onCut: async () => '' })) out += c;
    expect(JSON.parse(out).response).toBe("Let me check where the talks stand now. That's partly true. Boris Johnson did urge them to keep fighting.");
  });
  it('a [SHOW] report after the cut goes to onCut with the rest', async () => {
    let seen = null;
    let out = '';
    for await (const c of plainAsReply(pieces('The first sentence is long enough. ', 'The second one is long too. ', 'Three.\n[SHOW]\n- a\n- b'), 1, () => {}, { onCut: async (x) => { seen = x; return ''; } })) out += c;
    expect(JSON.parse(out).response).toBe('The first sentence is long enough.');
    expect(seen.rest).toBe('The second one is long too. Three.');
    expect(seen.report).toBe('- a\n- b');
  });
});

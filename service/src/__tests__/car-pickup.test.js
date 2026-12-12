// Car pickup, Dec 7 (boards 1309, 1310, 1311): one line answered once, scraps not kept, ΠAN's own
// voice not taken for his. Pure modules only: no database, no model. Made-up lines throughout.
// Run: npx vitest run src/__tests__/car-pickup.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import { turnResults } from '../turn-results.js';
import { turnJoin, noteTurnId, turnIdOf } from '../turn-join.js';
import { noteSaid, lastSaid, unsay, dropOwnTail } from '../own-tail.js';
import { ownEcho, soundAlike, soundOf, ECHO_LEAD_MS, ECHO_AFTER_MS } from '../own-echo.js';
import { cleanHeard, noWords, hadNotSpeech } from '../clean-heard.js';
import { fragmentFromScores, readsWhole, FRAGMENT_BAR, WHOLE_MAX_WORDS } from '../whole-line.js';
import { readFileSync } from 'fs';

describe('turn-join (board 1309): one line, one answer', () => {
  it('a key already answered is replayed, never run twice', () => {
    const r = turnResults();
    r.begin('car', 'k1');
    r.finish('car', 'k1', { type: 'done', result: { intent: 'query', response: 'It is noon.' } });
    const j = turnJoin({ results: r, device: 'car', turnKey: 'k1' });
    expect(j.replay?.result?.response).toBe('It is noon.');
  });
  it('another device cannot replay or join this device\'s turn', () => {
    const r = turnResults();
    r.begin('car', 'k1');
    r.finish('car', 'k1', { type: 'done', result: { response: 'x' } });
    expect(turnJoin({ results: r, device: 'pixel', turnKey: 'k1' }).replay).toBeUndefined();
    expect(turnJoin({ results: r, device: 'pixel', turnKey: 'k2', joinsTurn: 'k1' }).joins.state).toBe('unknown');
  });
  it('a joined turn names the earlier one and its state', () => {
    const r = turnResults();
    r.begin('car', 'kA');
    expect(turnJoin({ results: r, device: 'car', turnKey: 'kB', joinsTurn: 'kA' }).joins).toEqual({ key: 'kA', state: 'running' });
    r.finish('car', 'kA', { type: 'done', result: { response: 'Sure.' } });
    expect(turnJoin({ results: r, device: 'car', turnKey: 'kB', joinsTurn: 'kA' }).joins).toEqual({ key: 'kA', state: 'done' });
    expect(turnJoin({ results: r, device: 'car', turnKey: 'kB' }).joins).toBeNull();
    expect(turnJoin({ results: r, device: 'car', turnKey: 'kB', joinsTurn: 'kB' }).joins).toBeNull();
  });
  it('the hub turn id of a device key is kept two minutes', () => {
    noteTurnId('car', 'kA', 'hubturn1', 1000);
    expect(turnIdOf('car', 'kA', 2000)).toBe('hubturn1');
    expect(turnIdOf('car', 'kA', 1000 + 121_000)).toBeNull();
    expect(turnIdOf('pixel', 'kA', 2000)).toBeNull();
  });
  it('an answer never spoken is not ΠAN\'s last words any more', () => {
    noteSaid('dev1', 'The ferry leaves at nine.', 1000, 'k0');
    noteSaid('dev1', 'I will check the tyre pressure.', 2000, 'kA');
    expect(unsay('dev1', 'kX')).toBe(false);           // another turn's key: nothing changes
    expect(unsay('dev1', 'kA')).toBe(true);
    expect(lastSaid('dev1', 3000).words.slice(-2)).toEqual(['at', 'nine']);
    // own-tail now strips the words ΠAN really said last, not the unspoken ones
    expect(dropOwnTail('dev1', 'At nine. And the return one?', { now: 3000, began_ms: 200 })).toBe('And the return one?');
  });
});

describe('clean-heard (board 1310): characters that are not speech', () => {
  it('the app placeholder joined to words goes, the words stay', () => {
    expect(cleanHeard('\u2026 later')).toBe('later');
    expect(cleanHeard('\u2026')).toBe('');
    expect(noWords('\u2026')).toBe(true);
    expect(noWords('\u2026 later')).toBe(false);
  });
  it('U+FFFD, controls and zero-width marks go; real letters in any script stay', () => {
    expect(cleanHeard('open\uFFFD the\u0007 door\u200B')).toBe('open the door');
    expect(cleanHeard('\uFFFD\uFFFD')).toBe('');
    expect(cleanHeard('καλημέρα, τι ώρα είναι')).toBe('καλημέρα, τι ώρα είναι');
    expect(cleanHeard('今何時')).toBe('今何時');
    expect(hadNotSpeech('open\uFFFD door')).toBe(true);
    expect(hadNotSpeech('open the door')).toBe(false);
  });
});

describe('whole-line (board 1310): the opening of a line waits for the rest', () => {
  it('a fragment only when it leads whole by the bar', () => {
    expect(fragmentFromScores([{ cls: 'fragment', s: 0.70 }, { cls: 'whole', s: 0.60 }])).toBe(true);
    expect(fragmentFromScores([{ cls: 'fragment', s: 0.61 }, { cls: 'whole', s: 0.60 }])).toBe(false);
    expect(fragmentFromScores([{ cls: 'whole', s: 0.7 }, { cls: 'fragment', s: 0.5 }])).toBe(false);
    expect(fragmentFromScores(null)).toBe(false);
    expect(FRAGMENT_BAR).toBeGreaterThan(0);
  });
  it('read only for short lines of two words or more, never named or after the button', () => {
    expect(readsWhole({ words: 1 })).toBe(false);                    // a lone word may answer ΠAN
    expect(readsWhole({ words: 3 })).toBe(true);
    expect(readsWhole({ words: WHOLE_MAX_WORDS + 1 })).toBe(false);
    expect(readsWhole({ words: 3, named: true })).toBe(false);
    expect(readsWhole({ words: 3, addressedNow: true })).toBe(false);
  });
  it('the labels: both classes in every language, no line in both', () => {
    const j = JSON.parse(readFileSync(new URL('../whole-labels.json', import.meta.url), 'utf8'));
    const seen = new Map();
    for (const [lang, by] of Object.entries(j.lines)) {
      expect(by.whole?.length && by.fragment?.length, lang).toBeTruthy();
      for (const [c, ls] of Object.entries(by)) for (const t of ls) { expect(!seen.has(t) || seen.get(t) === c, t).toBe(true); seen.set(t, c); }
    }
  });
});

describe('own-echo (board 1311): ΠAN\'s own voice back through the car speaker', () => {
  const said = { words: ['i', 'set', 'the', 'alarm', 'for', 'seven'], at: 0 };
  it('a scrap whose sound began inside ΠAN\'s voice is echo, whatever voice ID says', () => {
    expect(ownEcho({ began_ms: -800, phoneWords: 1, his: 0.63, heard: ['toaster'], said }).echo).toBe(true);
    expect(ownEcho({ began_ms: -700, phoneWords: 0, his: 0.40, heard: ['\u2026'], said }).echo).toBe(true);
  });
  it('kept: named, clearly his, began after ΠAN stopped, or no timing', () => {
    expect(ownEcho({ began_ms: -800, phoneWords: 1, named: true, said }).echo).toBe(false);
    expect(ownEcho({ began_ms: -800, phoneWords: 1, his: 0.8, said }).echo).toBe(false);
    expect(ownEcho({ began_ms: -ECHO_LEAD_MS + 100, phoneWords: 1, heard: ['yes'], said }).echo).toBe(false);   // talked on ΠAN's last word
    expect(ownEcho({ began_ms: 400, phoneWords: 1, heard: ['yes'], said }).echo).toBe(false);
    expect(ownEcho({ phoneWords: 1, heard: ['yes'], said }).echo).toBe(false);
  });
  it('an answer while ΠAN waits for his yes is kept even when it shares the question\'s words (Dec 7)', () => {
    const q = { words: 'can i send it to him now'.split(' '), at: 0 };
    expect(ownEcho({ began_ms: 1400, phoneWords: 5, his: 0.67, heard: ['yes you can send it'], said: q }).echo).toBe(true);
    expect(ownEcho({ began_ms: 1400, phoneWords: 5, his: 0.67, heard: ['yes you can send it'], said: q, answering: true }).echo).toBe(false);
    expect(ownEcho({ began_ms: -800, phoneWords: 1, his: 0.3, heard: ['send'], said: q, answering: true }).echo).toBe(true);
  });
  it('a longer line that began in the speaker tail and sounds like ΠAN\'s last words', () => {
    const s = { words: 'the ferry to the island leaves at nine tomorrow morning'.split(' '), at: 0 };
    expect(ownEcho({ began_ms: 600, phoneWords: 6, heard: ['the fairy too the island leafs at'], said: s }).echo).toBe(true);
    expect(ownEcho({ began_ms: 600, phoneWords: 6, heard: ['what time does the bus come back'], said: s }).echo).toBe(false);
    expect(ownEcho({ began_ms: ECHO_AFTER_MS + 500, phoneWords: 6, heard: ['the fairy too the island leafs at'], said: s }).echo).toBe(false);
  });
  it('sound-alike compares letters as sound, and short ones count for nothing', () => {
    expect(soundOf('Kettle')).toBe(soundOf('kettle'));
    expect(soundAlike('alarm for heaven', ['i', 'set', 'the', 'alarm', 'for', 'seven'])).toBeGreaterThan(0.75);
    expect(soundAlike('directions', ['no', 'more', 'corrections'])).toBeGreaterThan(0.6);
    expect(soundAlike('where', ['your', 'keys'])).toBe(0);
  });
});

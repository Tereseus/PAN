import { describe, it, expect } from 'vitest';
import { answerLater, deliverWhenFree, floorFree, lateLines, sayLang, sayFor, noteSound, noteTurnStart, noteTurnEnd } from '../later-answer.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function* pieces(list, firstDelay = 0, gap = 0) {
  if (firstDelay) await wait(firstDelay);
  for (const p of list) { yield p; if (gap) await wait(gap); }
}
const all = async (gen) => { const out = []; for await (const x of gen) out.push(x); return out; };

describe('answerLater (board 1237)', () => {
  it('passes a reply through when its first words come in time', async () => {
    let called = false;
    const out = await all(answerLater(pieces(['Paris ', 'is the capital.']), { deferMs: 200, ack: 'ACK', later: () => { called = true; } }));
    expect(out).toEqual(['Paris ', 'is the capital.']);
    expect(called).toBe(false);
  });

  it('says the short line and hands the whole answer over later when the first words are slow', async () => {
    let got = null, deferred = false;
    const done = new Promise((r) => {
      const gen = answerLater(pieces(['The answer', ' is 42', '.'], 150, 5), { deferMs: 40, ack: 'ACK', onDefer: () => { deferred = true; }, later: (t, e) => { got = { t, e }; r(); } });
      all(gen).then((out) => expect(out).toEqual(['ACK']));
    });
    await done;
    expect(deferred).toBe(true);
    expect(got.t).toBe('The answer is 42.');
    expect(got.e).toBeUndefined();
  });

  it('a failure before the deadline is thrown, so the old fallbacks still work', async () => {
    async function* bad() { throw new Error('down'); }
    await expect(all(answerLater(bad(), { deferMs: 200, ack: 'ACK', later: () => {} }))).rejects.toThrow('down');
  });

  it('a failure after the line was said reaches later() with what came', async () => {
    async function* half() { await wait(60); yield 'Part one.'; throw new Error('cut'); }
    const got = await new Promise((r) => { all(answerLater(half(), { deferMs: 20, ack: 'ACK', later: (t, e) => r({ t, e }) })); });
    expect(got.t).toBe('Part one.');
    expect(got.e.message).toBe('cut');
  });
});

describe('the floor (who is talking)', () => {
  it('is not free while a turn is in flight, while he talks, or right after', () => {
    const d = 'dev-a';
    let now = 1_000_000;
    expect(floorFree(d, now, { held: () => false })).toBe(true);
    noteTurnStart(d, now);
    expect(floorFree(d, now + 5000, { held: () => false })).toBe(false);
    noteTurnEnd(d, now + 6000);
    expect(floorFree(d, now + 6500, { held: () => false, quietMs: 1500 })).toBe(false);
    expect(floorFree(d, now + 7600, { held: () => false, quietMs: 1500 })).toBe(true);
    noteSound(d, now + 8000);
    expect(floorFree(d, now + 8500, { held: () => false, quietMs: 1500 })).toBe(false);
    expect(floorFree(d, now + 9600, { held: () => false, quietMs: 1500 })).toBe(true);
    expect(floorFree(d, now + 9600, { held: () => true, quietMs: 1500 })).toBe(false);
  });

  it('waits for a free moment, then says it once, and the talk gets it', async () => {
    const d = 'dev-b';
    let t = 5_000_000;
    const askedAt = t;
    noteTurnStart(d, t + 100);   // he went on talking about something else
    const said = [];
    const clock = () => t;
    const step = async () => { t += 500; if (t === askedAt + 3000) noteTurnEnd(d, t); };
    const r = await deliverWhenFree(d, 'It is 42.', { lang: 'en', askedAt, deliver: (s) => said.push(s), now: clock, wait: step, stepMs: 500, quietMs: 1000, held: () => false });
    expect(r).toBe('said');
    expect(said).toEqual([sayFor('en').back + 'It is 42.']);
    expect(lateLines(d, 'User: hi\nPAN: hello', t)).toBe(`User: hi\nPAN: hello\nPAN: ${sayFor('en').back}It is 42.`);
    // Already in the talk: not added twice.
    const h = `User: hi\nPAN: ${sayFor('en').back}It is 42.`;
    expect(lateLines(d, h, t)).toBe(h);
  });

  it('says it plainly when nothing else was said in between', async () => {
    const d = 'dev-c';
    const said = [];
    const r = await deliverWhenFree(d, 'Done.', { askedAt: 10, deliver: (s) => said.push(s), now: () => 1e9, wait: async () => {}, held: () => false });
    expect(r).toBe('said');
    expect(said).toEqual(['Done.']);
  });

  it('drops an answer that never found a free moment', async () => {
    const d = 'dev-d';
    noteTurnStart(d, 0);
    let t = 0;
    const r = await deliverWhenFree(d, 'x', { deliver: () => { throw new Error('should not'); }, now: () => t, wait: async () => { t += 1000; }, maxWaitMs: 5000, held: () => false });
    expect(r).toBe('dropped');
  });
});

describe('the language it speaks in', () => {
  it('follows what the hub heard, else the script of the line', () => {
    expect(sayLang('what is the time', null)).toBe('en');
    expect(sayLang('τι ώρα είναι', null)).toBe('el');
    expect(sayLang('今何時ですか', null)).toBe('ja');
    expect(sayLang('qué hora es', 'es')).toBe('es');
    expect(sayLang('hola', 'pt')).toBe('en');
    expect(sayFor('el').ack).toMatch(/[Ͱ-Ͽ]/);
  });
});

describe('the reply envelope', async () => {
  const { envelope, replyText } = await import('../later-answer.js');
  it('sends the short line the way every reply goes', () => {
    expect(JSON.parse(envelope('Still on it.'))).toEqual({ to: 'pan', response: 'Still on it.', intent: 'query', addressed: 0.9 });
  });
  it('unwraps a whole reply, a cut one, and a plain one; a tag is no answer', () => {
    expect(replyText('{"to":"pan","response":"The sky is \\"blue\\".","intent":"query","addressed":0.9}')).toBe('The sky is "blue".');
    expect(replyText('{"to":"pan","response":"Cut sho')).toBe('Cut sho');
    expect(replyText('Plain words.')).toBe('Plain words.');
    expect(replyText('{"intent":"ambient","addressed":0.1,"response":"[AMBIENT]"}')).toBe('');
    expect(replyText('')).toBe('');
  });
  it('the late answer comes out unwrapped', async () => {
    const got = await new Promise((r) => {
      all(answerLater(pieces(['{"to":"pan","response":"', 'It is 42.', '","intent":"query","addressed":0.9}'], 60), { deferMs: 10, ack: envelope('ACK'), decode: replyText, later: (t) => r(t) }));
    });
    expect(got).toBe('It is 42.');
  });
});

describe('a turn that stops reading after the short line (the usual case)', () => {
  it('still collects and hands over the answer', async () => {
    const got = await new Promise((r) => {
      (async () => {
        for await (const x of answerLater(pieces(['Late ', 'answer.'], 80), { deferMs: 10, ack: 'ACK', later: (t) => r(t) })) {
          expect(x).toBe('ACK');
          break;   // the turn ends here and never asks for more
        }
      })();
    });
    expect(got).toBe('Late answer.');
  });
});

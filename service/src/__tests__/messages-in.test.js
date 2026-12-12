import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMessage, takeMessages, recentMessages, messageLine, messagesLine, maskCodes, _resetMessages,
  parseJudge, judgePrompt, workLines, byChat, judgeLater, recentPicks, hisProject } from '../messages-in.js';

const NOW = 1_800_000_000_000;
const msg = (o = {}) => ({ app: 'com.discord', app_name: 'Discord', conversation: 'general', sender: 'Alex', text: 'what does the hub cost?', at: NOW - 1000, group: true, ...o });

describe('messages from his other apps (board 1367)', () => {
  beforeEach(() => _resetMessages());

  it('takes a message and keeps it for Intuition', () => {
    const fresh = takeMessages([msg()], 'pixel', NOW);
    assert.equal(fresh.length, 1);
    assert.equal(recentMessages(3600_000, NOW)[0].sender, 'Alex');
    assert.equal(recentMessages(3600_000, NOW)[0].device, 'pixel');
  });

  it('drops a message sent twice and lines that are not messages', () => {
    takeMessages([msg()], null, NOW);
    assert.equal(takeMessages([msg(), { app: 'x', text: '  ' }, null, { text: 'no app' }], null, NOW).length, 0);
  });

  it('a time from the future is taken as now', () => {
    assert.equal(cleanMessage(msg({ at: NOW + 3600_000 }), NOW).at, NOW);
  });

  it('masks one-time codes and card numbers', () => {
    assert.match(maskCodes('Your verification code is 482913. Do not share it.'), /\[CODE\]/);
    assert.doesNotMatch(maskCodes('Your verification code is 482913.'), /482913/);
    assert.doesNotMatch(maskCodes('card 4111 1111 1111 1111'), /4111 1111 1111 1111/);
    assert.equal(maskCodes('see you at 5 tomorrow'), 'see you at 5 tomorrow');
  });

  it('says who wrote where, for Memory and search', () => {
    assert.equal(messageLine(cleanMessage(msg(), NOW)), 'Alex on Discord, in general: what does the hub cost?');
    assert.equal(messageLine(cleanMessage(msg({ conversation: 'Alex', group: false }), NOW)), 'Alex on Discord: what does the hub cost?');
  });

  it('sums up what came in', () => {
    takeMessages([msg(), msg({ text: 'and the email part?' }), msg({ app: 'com.instagram.android', app_name: 'Instagram', sender: 'Mia', text: 'tulips!' })], null, NOW);
    assert.equal(messagesLine(recentMessages(3600_000, NOW)), '3 messages: Mia on Instagram, Alex on Discord (2)');
    assert.equal(messagesLine([]), '');
  });

  it('reads the judge answer and refuses anything else', () => {
    assert.deepEqual(parseJudge('work | ΠAN | Alex asks about the price of the hub'), { about: 'work', project: 'ΠAN', why: 'Alex asks about the price of the hub' });
    assert.deepEqual(parseJudge('**friend | - | his friend asks how he is**'), { about: 'friend', project: null, why: 'his friend asks how he is' });
    assert.equal(parseJudge('nothing | - | an ad').about, 'nothing');
    assert.equal(parseJudge('I think this matters'), null);
    assert.equal(parseJudge('maybe | - | x'), null);
  });

  it('gives the judge his work and the chat', () => {
    const work = workLines({ waiting_on_owner: ['Ana (supplier): the board quote'], projects: [{ name: 'ΠAN', summary: 'a voice assistant' }] });
    assert.match(work, /waiting on him: Ana/);
    assert.match(work, /project ΠAN: a voice assistant/);
    const p = judgePrompt([cleanMessage(msg(), NOW)], work);
    assert.match(p, /on Discord \(group "general"\)/);
    assert.match(p, /KIND \| PROJECT \| REASON/);
    assert.match(p, /Alex: what does the hub cost\?/);
    assert.equal(workLines(null), '');
  });

  it('one judgement per chat, only on the hub model, picks kept', async () => {
    const fresh = takeMessages([msg(), msg({ text: 'and email?' }), msg({ app: 'x.ads', app_name: 'Shop', conversation: '', sender: 'Shop', text: '50% off' })], null, NOW);
    assert.equal(byChat(fresh).length, 2);
    const asked = [];
    const picked = [];
    await judgeLater(fresh, { noWait: true, read: () => 'ollama:pan-gemma-r4', notes: () => null,
      ask: async (p, model) => { asked.push(model); return /50% off/.test(p) ? 'nothing | - | an ad' : 'work | ΠAN | asks about the price'; },
      onPick: (m, j) => picked.push([m.sender, j.about]) });
    assert.deepEqual(asked, ['ollama:pan-gemma-r4', 'ollama:pan-gemma-r4']);
    assert.deepEqual(picked, [['Alex', 'work']]);
    assert.equal(recentPicks(3600_000, NOW).length, 2);
  });

  it('a cloud model is never asked', async () => {
    const fresh = takeMessages([msg({ text: 'secret plans' })], null, NOW);
    let asked = 0;
    await judgeLater(fresh, { noWait: true, read: () => 'openrouter:deepseek', notes: () => null, ask: async () => { asked++; return 'work | - | x'; } });
    assert.equal(asked, 0);
  });

  it('keeps a project name only when it is one of his', () => {
    const notes = { projects: [{ name: 'Robot arm' }, { name: 'Bakery site' }] };
    assert.equal(hisProject('Robot arm', notes), 'Robot arm');
    assert.equal(hisProject('the robot arm', notes), 'Robot arm');
    assert.equal(hisProject('Board Co', notes), null);
    assert.equal(hisProject('', notes), null);
  });

  it('tells the judge who a known sender is and reports every judgement', async () => {
    const fresh = takeMessages([msg({ sender: 'Night Owl', conversation: '', group: false, text: 'bbq saturday?' })], null, NOW);
    let prompt = '';
    const judged = [];
    await judgeLater(fresh, { noWait: true, read: () => 'ollama:pan-gemma-r4', notes: () => null, whoIs: () => 'Alex',
      ask: async (p) => { prompt = p; return 'friend | - | an invite to a barbecue'; }, onJudged: (chat, j) => judged.push([chat.length, j.about]) });
    assert.match(prompt, /He knows the sender: Night Owl is Alex\./);
    assert.deepEqual(judged, [[1, 'friend']]);
  });
});

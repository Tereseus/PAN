// How much of a reply is said out loud, decided by the situation (board 1262 step 2, the owner Dec 5:
// nothing about how much ΠAN says should be a fixed rule; "everything has a variance").
//
// Until now every spoken reply on the model roads stopped after three sentences (router.js
// HUB_SENTENCES), wherever he was, and whatever came after the third sentence was lost. A "say that
// again" always meant the whole last reply word for word (the set-aside board 1260 build).
//
// Now Intuition decides, once per turn, before anything is said:
//   - how many sentences are said now: more in the car (he cannot read a screen), fewer at his
//     computer, with people around or with something playing, when the device can show the rest;
//   - where the rest goes: his screen (a device that can show a report, board 1230), else nowhere;
//   - when only part was said, whether to offer the rest in a few words. That needs judgement, so a
//     small model reads what was said and what was not; it leans to NOT offering (a standing "want
//     the rest?" is annoying) and offers only when something he needs was left out;
//   - for a repeat ask (say-again.js): the same words he heard, only the part that was spoken (the
//     rest is still on his screen), the first part with the whole on the screen, or, when he asks
//     again after a repeat, the same thing put more simply (a model writes it).
//
// The situation is read by code from what the hub already has: the turn's own car flag and GPS
// speed, Intuition's where (intuition/where.js: car, computer, phone), voices heard in the room,
// whether his voice was the one heard, media playing on the device, and whether the device has a
// screen ΠAN can write to. No word list. A model is asked only when a reply ran past what is said
// now, or for a simpler repeat; everything else is plain code (well under a millisecond).

export const SHARE = {
  car: 6,          // sentences said in the car: he cannot read a screen, so nearly all of it
  screen: 3,       // a device that can show the rest: the start, before anything takes some off
  noScreen: 3,     // no screen to show the rest on: the start is the same, but it never drops below 2
  least: 1,        // never fewer than this with a screen to show the rest
  leastNoScreen: 2,
};
export const SNAPSHOT_FRESH_MS = 5 * 60_000;   // Intuition's where older than this is not used
export const ROOM_MS = 2 * 60_000;              // room voices heard this recently: people are around
export const DRIVING_KMH = 20;
export const JUDGE_MS = 2500;                   // a judgement that takes longer is dropped (no offer)
export const SIMPLER_MS = 3500;                 // a simpler repeat that takes longer: the same words

/**
 * Pure: the situation for this turn.
 *   context   the turn's context (sensors, can_report, voice_his, media_playing, device_id)
 *   snapshot  Intuition's current snapshot, or null
 *   overheard room voices heard in the last ROOM_MS
 * Returns { place: 'car'|'computer'|'phone'|null, screen, others, busy, why: [] }. A bench device
 * reads only its own turn: the snapshot is his real one.
 */
export function readSituation(context = {}, { snapshot = null, overheard = 0, now = Date.now() } = {}) {
  const why = [];
  const bench = /-bench$/.test(String(context.device_id || ''));
  const s = context.sensors || {};
  const speed = Number(s?.phone?.gps?.speed);   // m/s from the phone
  const fresh = !bench && snapshot && Number.isFinite(snapshot.as_of) && now - snapshot.as_of < SNAPSHOT_FRESH_MS;
  const kind = fresh ? snapshot.signals?.where_kind || null : null;
  let place = null;
  if (s?.car === true) { place = 'car'; why.push('car mode on the device'); }
  else if (Number.isFinite(speed) && speed * 3.6 >= DRIVING_KMH) { place = 'car'; why.push(`moving at ${Math.round(speed * 3.6)} km/h`); }
  else if (kind) { place = kind; why.push(`Intuition: ${kind}`); }
  const others = context.voice_his === false || (!bench && overheard >= 2);
  if (others) why.push(context.voice_his === false ? 'not his voice' : 'people around');
  const busy = !!context.media_playing;
  if (busy) why.push('something playing');
  const screen = !!context.can_report && place !== 'car';
  if (context.can_report && !screen) why.push('cannot read the screen now');
  return { place, screen, others, busy, why };
}

/**
 * Pure: how much is said now. { sentences, rest: 'screen'|'none', judge } where judge says a model
 * may be asked whether to offer the rest when the reply runs past it.
 */
export function shareFor(sit = {}, { canShow = false } = {}) {
  if (sit.place === 'car') return { sentences: SHARE.car, rest: canShow ? 'screen' : 'none', judge: true };
  let n = sit.screen ? SHARE.screen : SHARE.noScreen;
  if (sit.place === 'computer') n--;
  if (sit.others) n--;
  if (sit.busy) n--;
  n = Math.max(sit.screen ? SHARE.least : SHARE.leastNoScreen, n);
  return { sentences: n, rest: sit.screen ? 'screen' : 'none', judge: true };
}

/** The sentences of a spoken reply (the same end marks plainAsReply cuts at). */
export function sentencesOf(text) {
  const out = [];
  const s = String(text || '').trim();
  const re = /[.!?]+["')\]]?(?:\s+|$)|[。！？]+[」』）]?\s*/g;
  let from = 0, m;
  while ((m = re.exec(s))) { out.push(s.slice(from, m.index + m[0].length).trim()); from = m.index + m[0].length; }
  if (from < s.length) out.push(s.slice(from).trim());
  return out.filter(Boolean);
}

/**
 * Pure: how to say the last reply again. last: { text, spoken, shown, again } from say-again.js.
 * Returns { how: 'same'|'part'|'simpler', say, show } where show is the text for his screen (or '').
 */
export function againHow(last, sit = {}, share = shareFor(sit), { lost = false } = {}) {
  if (!last) return null;
  const spoken = String(last.spoken || last.text || '').trim();
  const whole = String(last.text || spoken).trim();
  // He asked again after it was already said again, or he is lost with the answer (lost-ask.js,
  // report 119): he did not get it, not just not hear it, so the same words will not help.
  if ((last.again || 0) >= 1 || lost) return { how: 'simpler', say: spoken, show: '' };
  // Only part was said and the rest is on his screen: the part he heard, the rest is still there.
  if (last.shown && sit.screen) return { how: 'part', say: spoken, show: '' };
  // The rest went to a screen he cannot read now (he got in the car): as much as is said here.
  const parts = sentencesOf(last.shown ? whole : spoken);
  if (parts.length > share.sentences) {
    const say = parts.slice(0, share.sentences).join(' ');
    return { how: 'part', say, show: sit.screen ? whole : '' };
  }
  return { how: 'same', say: last.shown && !sit.screen ? whole : spoken, show: '' };
}

/** The line a spoken-reply prompt gets about the screen, by the situation ('' when nothing to add). */
export function shareLine(sit = {}) {
  if (sit.place === 'car') return 'Right now he is driving and cannot read a screen: whatever he needs goes in the spoken reply; anything after [SHOW] is only for later.';
  const why = [sit.place === 'computer' && 'he is at his computer', sit.others && 'people are around him', sit.busy && 'something is playing'].filter(Boolean);
  if (why.length) return `Right now ${why.join(' and ')}: keep the spoken reply to the short answer and put any details on his screen.`;
  return '';
}

/** The judge's prompt: whether what was not said holds something he needs now. */
export function offerPrompt({ spoken, rest, shown, place }) {
  return [
    'A voice assistant answered him out loud, but only the first part of its reply was spoken.',
    `Spoken: ${spoken}`,
    `Not spoken${shown ? ' (it is on his screen)' : place === 'car' ? ' (he is driving and cannot read his screen)' : ''}: ${rest}`,
    'He finds a standing "want the rest?" annoying, so almost always the answer is NONE: reply with only NONE.',
    'More detail, more steps, examples, reasons or background are never a reason to offer, and neither is the rest being on his screen.',
    'Only when leaving it unsaid could make him miss something that matters right now (a safety warning, a deadline, a cost or a number he must act on) that the spoken part does not say,'
      + ' reply with only a few words (at most ten) in the language of the reply, telling him there is more and what it is about.',
  ].join('\n');
}

/** The simpler repeat's prompt. */
export function simplerPrompt(spoken, line) {
  return [
    `He asked a voice assistant to say its last reply again, it did, and now he asks again: "${String(line || '').slice(0, 200)}".`,
    `The reply: ${spoken}`,
    'Say it again more simply: the same facts, plainer and fewer words, at most two short sentences, in the language of the reply.',
    'Only the words to say out loud. No markdown.',
  ].join('\n');
}

/** Pure: the judge's answer read: '' for none, else the few words (one line, no tags). */
export function readOffer(raw) {
  const t = String(raw || '').replace(/\[[^\]]*\]/g, '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
  const bare = t.replace(/[^\p{L}]/gu, '').toUpperCase();
  if (!bare || bare === 'NONE' || bare.startsWith('NONE')) return '';
  return t.split(/\s+/).length > 14 ? '' : t.replace(/^["']|["']$/g, '');
}

/**
 * A few words from a small model, or '' (none in time, or no model). His own smart model's kept-open
 * program when it is free and the words may go there (up: every line of his goes to his own Claude),
 * else the hub's own small model (voice_talk_sheet_model / voice_world_model). Never a fresh
 * program per call and never another cloud. Never throws.
 */
export async function smallWords(prompt, { ms = JUDGE_MS, up = false, maxTokens = 80, caller = 'router-say-share' } = {}) {
  const t0 = Date.now();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  let by = 'none';
  try {
    const [{ askAIStream }, { readyFor }, { smartModel }, { smallModel }] = await Promise.all([
      import('../llm.js'), import('../smart-ready.js'), import('../smart-model-pick.js'), import('../talk-sheet/index.js')]);
    const smart = up ? smartModel() : '';
    const model = smart && readyFor(smart, caller) ? smart : smallModel();
    if (!model) return { words: '', by, ms: Date.now() - t0 };
    by = model === smart ? 'smart' : 'hub';
    let raw = '';
    const it = askAIStream(prompt, { model, caller, maxTokens, timeout: ms, temperature: 0, signal: stop.signal, _skipAnonymize: by === 'hub' });
    for await (const c of it) { raw += c; if (stop.signal.aborted) break; }
    return { words: raw.trim(), by, ms: Date.now() - t0 };
  } catch (e) {
    return { words: '', by, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 80) };
  } finally { clearTimeout(timer); }
}

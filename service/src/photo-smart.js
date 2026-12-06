// Photos to the person's smart model (the owner, Dec 4 2026: "photos go straight to Claude"), with
// "Send everything to my smart model" on (smart-more.js 'all'). The photo itself goes to the kept
// open Claude program (smart-ready.js) with his question; the local reader (moondream through the
// photo reader, routes/api.js lookAndAnswer) answers when the smart model is not a Claude model,
// is not ready, or fails.
//
// Why: on his 7 photos (docs/SPEEDS.md, Dec 4) Claude Sonnet 5.5 named 15 of 15 things, first word
// 1.1 s, whole answer 2.2 s; Haiku 5.5 15 of 15, 1.3 s and 2.0 s. moondream: 10 of 15 in 9.7 s.
//
// A photo cannot be scrubbed: it goes as it is. Only with the switch on, only the owner's own photos
// (never a bench photo or another person's).

export const READY_WAIT_MS = 4000;

/** Pure: the image block for Claude, from base64 (JPEG unless it starts like a PNG). */
export function imageBlock(b64) {
  const data = String(b64 || '').replace(/^data:image\/\w+;base64,/, '');
  const media = data.startsWith('iVBOR') ? 'image/png' : 'image/jpeg';
  return { type: 'image', source: { type: 'base64', media_type: media, data } };
}

/** Pure: the words that go with the photo. what: 'screenshot' for a screenshot he took (board 1262). */
export function photoPrompt(asked, what = 'photo') {
  return [
    what === 'screenshot'
      ? 'He just took this screenshot of his phone\'s screen and asked you about it out loud.'
      : 'He just took this photo with his phone camera and asked you about it out loud.',
    `He asked: "${String(asked || 'What is in this photo?').replace(/"/g, "'")}"`,
    'Answer him in one or two short spoken sentences, talking to him as "you": what it is and what it looks like, as specifically as the photo allows. If words are written in it, say what they say in a few words. Never guess a brand or a name you cannot see. No markdown, no lists.',
  ].join('\n\n');
}

/**
 * The smart model's answer about the photo, or '' when it is not used or fails (the caller then
 * asks the local reader). Never throws.
 */
export async function photoToSmart(image, asked, { timeoutMs = 20_000, what = 'photo' } = {}) {
  try {
    const { smartMoreAll } = await import('./smart-more.js');
    if (!smartMoreAll('')) return '';
    const { smartModel } = await import('./smart-model-pick.js');
    const { readyFor } = await import('./smart-ready.js');
    // Not ready yet (it starts in about 2 s, and readyFor asks for it to start): wait a little,
    // the local reader is slower than that anyway (9.7 s a photo).
    const t0 = Date.now();
    let kept = readyFor(smartModel(), 'router-photo');
    while (!kept && Date.now() - t0 < READY_WAIT_MS) { await new Promise((r) => setTimeout(r, 250)); kept = readyFor(smartModel(), 'router-photo'); }
    if (!kept) { console.log(`[photo-smart] the smart model is not ready after ${Date.now() - t0} ms: the local reader answers`); return ''; }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let text = '';
    try {
      for await (const piece of kept.ask([imageBlock(image), { type: 'text', text: photoPrompt(asked, what) }], { signal: ac.signal })) text += piece;
    } finally { clearTimeout(timer); }
    text = text.trim();
    console.log(`[photo-smart] the smart model answered in ${Date.now() - t0} ms (${text.length} chars)`);
    return text;
  } catch (e) {
    console.log(`[photo-smart] failed (${e.message}): the local reader answers`);
    return '';
  }
}

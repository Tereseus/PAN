// device-triggers.js — what happened on his devices, for Intuition (board 1262).
//
// The owner, Dec 5: every screenshot he takes on his phone goes to the hub, and every action or
// trigger on his devices should reach Intuition, the file itself or just the fact it happened. He
// takes a screenshot, then says "what is that?": ΠAN should know the screenshot is what he means and
// look at it, the way it answers about a photo.
//
// One intake (POST /api/v1/triggers, routes/api.js) for every kind; a later trigger only adds a row
// to TRIGGER_KINDS. Each one is kept here in memory (the newest of each kind, for the situation line
// and Intuition's signals) and as a DeviceTrigger row in the events table (the record).
//
// A screenshot is kept on the hub (data/screenshots, not a served folder). The hub's own photo reader
// describes it once, when it arrives, and the hub's own text model says whether the description shows
// money or identity details (judgeSensitive). Then:
//   - a look (routes/api.js /vision) uses it while it is fresh and newer than the last camera photo,
//     unless his line names the camera (camera-ask.js namesCamera);
//   - it goes to his smart model only on such a look, and only when it was judged not sensitive;
//   - the situation line says only that he took one and how long ago, never what it shows.

import { scrubSecrets } from './memory-tool.js';

/** The kinds a device may report. image: the trigger carries a picture. situation: the voice
 *  model's situation line says it happened (the rest reach Intuition's signals only). */
export const TRIGGER_KINDS = {
  screenshot: { image: true, situation: true, says: 'he took a screenshot on his phone' },
  app_opened: { image: false, situation: false, says: 'he opened the ΠAN app on his phone' },
};

export const isTriggerKind = (k) => Object.prototype.hasOwnProperty.call(TRIGGER_KINDS, String(k || ''));

// A screenshot is what "what is that?" means for this long after he took it.
export const SCREENSHOT_FRESH_MS = 3 * 60_000;
// The fact stays in the situation line and the signals this long.
export const TRIGGER_SHOWN_MS = 10 * 60_000;

const _last = new Map();   // kind -> { kind, at, device }
let _shot = null;          // the newest screenshot, see keepScreenshot

/** Notes a trigger in memory. at: when it happened on the device (ms), else now. */
export function noteTrigger({ kind, at, device = null } = {}, now = Date.now()) {
  if (!isTriggerKind(kind)) return null;
  const t = { kind, at: Number.isFinite(Number(at)) && Number(at) > 0 && Number(at) <= now + 60_000 ? Number(at) : now, device: device ? String(device).slice(0, 60) : null };
  _last.set(kind, t);
  return t;
}

/** The newest trigger of each kind in the last maxAgeMs, newest first. */
export function recentTriggers(now = Date.now(), maxAgeMs = TRIGGER_SHOWN_MS) {
  return [..._last.values()].filter((t) => now - t.at < maxAgeMs).sort((a, b) => b.at - a.at);
}

/** Spoken age: "40 s ago", "3 min ago". */
export function agoWords(ms) {
  if (!Number.isFinite(ms) || ms < 10_000) return 'a few seconds ago';
  if (ms < 90_000) return `${Math.round(ms / 10_000) * 10} s ago`;
  const min = Math.round(ms / 60_000);
  return `${min} min ago`;
}

/** The situation line's part: "he took a screenshot on his phone 40 s ago", or ''. Only the fact. */
export function triggerLine(now = Date.now()) {
  return recentTriggers(now).filter((t) => TRIGGER_KINDS[t.kind].situation)
    .map((t) => `${TRIGGER_KINDS[t.kind].says} ${agoWords(now - t.at)}`).join('; ');
}

/**
 * Keeps the newest screenshot: { at, device, image_base64, file, description, sensitive, ready }.
 * description and sensitive are filled in when the reader is done; ready resolves then.
 */
export function keepScreenshot(shot) {
  _shot = { description: '', sensitive: null, ...shot };
  return _shot;
}

/** The newest screenshot while it is within maxAgeMs, else null. */
export function lastScreenshot(maxAgeMs = 15 * 60_000, now = Date.now()) {
  return _shot && now - _shot.at < maxAgeMs ? _shot : null;
}

/** For the tests. */
export function _resetTriggers() { _last.clear(); _shot = null; }

/**
 * Pure: whether a look uses the screenshot instead of the camera's picture. It is fresh, it came
 * after the last camera photo ΠAN looked at, and his line does not name the camera.
 */
export function screenshotForLook(shot, { now = Date.now(), lastCameraAt = 0, namedCamera = false } = {}) {
  if (!shot?.image_base64 || namedCamera) return false;
  return now - shot.at < SCREENSHOT_FRESH_MS && shot.at > (Number(lastCameraAt) || 0);
}

/** Pure: the question to the hub's own text model about a screenshot's description. */
// Two questions, asked the two ways round: a yes/no, and which kind of thing it shows. On the hub's
// model the yes/no alone said "no" to a made-up bank card twice in four (dev test, Dec 5); the two
// together have to agree that nothing of the kind is there.
export function sensitivePrompt(description, way = 'yes_no') {
  return [
    'Here is what a screenshot from his phone shows, as a picture reader described it:',
    `"${String(description || '').replace(/"/g, "'").slice(0, 1200)}"`,
    ...(way === 'kind'
      ? ['Which one of these does it show: card, bank, money, identity, password, code, key, or none?', 'Answer with that one word.']
      : ['Does it show any of these: a payment card, a bank account or IBAN, an account number, a balance or a money transfer, an identity document or its number, a password, a PIN, a one-time code, or a secret key?',
        'Answer with one word: yes or no.']),
  ].join('\n');
}

/**
 * Whether a screenshot shows money or identity details, from the hub's own description: true keeps it
 * on the hub. A description holding a card, account or key format (memory-tool.js scrubSecrets) is
 * sensitive without asking; otherwise the hub's own text model is asked both questions, and only a
 * clear "no" and a clear "none" let it out. No description, any other answer, or an error: sensitive
 * (it stays home).
 *   ask(prompt) -> the model's answer text
 */
export async function judgeSensitive(description, ask) {
  const d = String(description || '').trim();
  if (!d) return true;
  if (scrubSecrets(d) !== d) return true;
  try {
    const yesNo = String(await ask(sensitivePrompt(d, 'yes_no')) || '').trim().toLowerCase();
    if (!/^no\b/.test(yesNo)) return true;
    const kind = String(await ask(sensitivePrompt(d, 'kind')) || '').trim().toLowerCase();
    return !/^none\b/.test(kind);
  } catch {
    return true;
  }
}

/** Waits for a screenshot's reader up to ms; true when it is done. */
export async function screenshotReady(shot, ms = 15_000) {
  if (!shot?.ready) return shot?.sensitive != null;
  let timer;
  const done = await Promise.race([shot.ready.then(() => true, () => false), new Promise((r) => { timer = setTimeout(() => r(false), ms); })]);
  clearTimeout(timer);
  return done && shot.sensitive != null;
}

// clean-heard.js: characters that are not speech, taken out of a heard line by code (board 1310).
//
// Not a judgement of what a line means: only characters no ear writes for speech.
// - U+FFFD, the replacement character: bytes that were not valid text somewhere on the way.
// - control characters (C0 and C1, not the plain space) and zero-width marks.
// - the app's UNHEARD placeholder "…" (stt/SttEngine.kt): the phone's ear wrote no words for a clip.
//   As the whole line it is handled as words_unheard. Joined to the next words by the app's carry-on
//   (the placeholder and one word, car Dec 7 14:24:47), it reached the hub as if it were part of what he said, and read
//   as broken characters wherever the log was opened as Windows-1252 ("â€¦").
// What is left is the line; '' means no words at all.

const UNHEARD = '\u2026';
const NOT_SPEECH = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200D\u2060\uFEFF]/g;

/** The line without characters that are not speech, spaces evened out. */
export function cleanHeard(text) {
  return String(text ?? '')
    .replace(NOT_SPEECH, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== UNHEARD && w !== '...')
    .join(' ')
    .trim();
}

/** True when the line had characters that are not speech in it (for the log). */
export function hadNotSpeech(text) {
  return cleanHeard(text) !== String(text ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
}

/** True when nothing with a letter or a digit is left: the ear wrote no words. */
export function noWords(text) {
  return !/[\p{L}\p{N}]/u.test(cleanHeard(text));
}

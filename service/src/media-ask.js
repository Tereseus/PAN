// "Turn the music down a bit", "louder", "pause the music", "next song": read by code, done on the
// phone by an action (app 0.5.79+, PanForegroundService "media"), said by code (board 1169).
//
// Why: on the hearing bench (Nov 30) "Pan, turn the music down a bit" got "Done. Muted." from the
// voice model, with a music action whose words were "turn down", which the phone would have
// searched as a song. Nothing in ΠAN could change the volume.
import { appBuildOn } from './navigate-ask.js';

export const MEDIA_MIN_CODE = 208;
export const MEDIA_MIN_NAME = '0.5.79';

const THING = '(?:the\\s+)?(?:music|volume|sound|song|radio|audio|it|that|this)';
const DOWN = new RegExp(`\\b(?:turn|bring|put|take)\\s+${THING}\\s+down\\b|\\bturn\\s+down\\s+${THING}\\b|\\b(?:lower|reduce|drop)\\s+(?:the\\s+)?(?:volume|music|sound)\\b|\\b(?:volume|music|sound)\\s+down\\b|\\b(?:quieter|softer|less\\s+loud)\\b|\\btoo\\s+loud\\b`, 'i');
const UP = new RegExp(`\\b(?:turn|bring|put|crank)\\s+${THING}\\s+up\\b|\\bturn\\s+up\\s+${THING}\\b|\\b(?:raise|increase|boost)\\s+(?:the\\s+)?(?:volume|music|sound)\\b|\\b(?:volume|music|sound)\\s+up\\b|\\blouder\\b|\\bcan'?t\\s+hear\\s+(?:the\\s+)?(?:music|song)\\b`, 'i');
const PAUSE = /\b(?:pause|stop)\s+(?:the\s+)?(?:music|song|playback|track|radio|podcast)\b|\bpause\s+(?:it|that|this)\b/i;
const PLAY = /\b(?:resume|unpause|continue)\s+(?:the\s+)?(?:music|song|playback|track|podcast)\b|\bplay\s+(?:the\s+)?(?:music|song|it)\s+again\b|\bunpause\b/i;
const NEXT = /\b(?:next|skip(?:\s+(?:this|the))?)\s+(?:song|track)\b|\bskip\s+(?:it|this\s+one)\b|\bnext\s+one\b/i;
const PREV = /\b(?:previous|last|go\s+back\s+(?:a|one)|back\s+one)\s+(?:song|track)\b|\bplay\s+the\s+(?:previous|last)\s+(?:song|track)\b/i;
// "a bit" is one or two steps; "a lot" or "way" four; plain two.
const LITTLE = /\b(?:a\s+(?:little|bit|touch|tad)(?:\s+bit)?|slightly|a\s+notch|one\s+notch)\b/i;
const LOTS = /\b(?:a\s+lot|way|much|loads|all\s+the\s+way)\b/i;
// Lines about volume that are not asks: "the music was too loud last night", "he turned it down".
const NOT_ASK = /\b(?:was|were|had|has been|is always|he|she|they|you)\s+(?:turned|turning|too|so)\b|\byesterday|last\s+night\b/i;

/** What he asks of the music: { op: 'down'|'up'|'pause'|'play'|'next'|'previous', steps } or null. */
export function mediaAsk(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 16 || NOT_ASK.test(t)) return null;
  const steps = LITTLE.test(t) ? 1 : LOTS.test(t) ? 4 : 2;
  if (PAUSE.test(t)) return { op: 'pause', steps: 0 };
  if (PLAY.test(t)) return { op: 'play', steps: 0 };
  if (NEXT.test(t)) return { op: 'next', steps: 0 };
  if (PREV.test(t)) return { op: 'previous', steps: 0 };
  if (DOWN.test(t)) return { op: 'down', steps };
  if (UP.test(t)) return { op: 'up', steps };
  return null;
}

const SAYS_MUSIC = /\b(?:music|volume|sound|song|radio|audio|track|playback|podcast|louder|quieter|softer)\b|\btoo\s+loud\b/i;
const SAY = { down: 'Turning it down.', up: 'Turning it up.', pause: 'Paused.', play: 'Playing again.', next: 'Next song.', previous: 'Going back one.' };

/** The whole turn for a music ask, or null. Older apps get a plain line and no action. */
export function mediaTurn(text, context = {}) {
  const ask = mediaAsk(text);
  if (!ask) return null;
  // "Turn it up" with no music named could be the heating: only while something plays.
  if (!SAYS_MUSIC.test(String(text)) && !context.media_playing) return null;
  const bench = /-bench$/.test(String(context.device_id || ''));
  const build = bench ? null : appBuildOn(context.device_id);
  if (!bench && build && build.code < MEDIA_MIN_CODE) {
    return { intent: 'query', addressed: 1, importance: 0.3, reason: 'media_old_app',
      response: `I can do that once the ΠAN app on this phone is updated to ${MEDIA_MIN_NAME}. Nothing changed yet.` };
  }
  return { intent: 'device', addressed: 1, importance: 0.3, query: ask.op,
    response: SAY[ask.op],
    actions: [{ target: 'device', device_type: 'phone', type: 'media', args: { op: ask.op, steps: String(ask.steps) } }] };
}

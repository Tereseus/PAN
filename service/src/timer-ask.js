// Timers and alarms set for real (the owner, Nov 28: "fix the timer"). The quick assist bench
// found "Set a timer for ten minutes." answered "Ten minutes it is." with no timer: the phone's
// own shortcut only knew digits ("10 minutes"), its speech to text writes words ("ten"), so the
// line went to the hub and the voice model said yes to something nothing did.
//
// Now the hub reads the length or the time off the line with code and sends the phone an action
// (set_timer, set_alarm); app 0.5.72 sets it in the phone's own clock app. An older app gets a
// plain line that says it needs the update, never a promise.
//
// "Remind me to X at five" becomes an alarm at five with X as its label. A reminder by place
// ("when I get home") is not something ΠAN can do yet, and it says so.
import { appBuildOn } from './navigate-ask.js';

export const TIMER_MIN_CODE = 201;
export const TIMER_MIN_NAME = '0.5.72';

const ONES = { zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM = '(?:\\d+(?:\\.\\d+)?|(?:(?:twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?)|zero|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)';

/** "twenty five", "45", "a" -> a number, or null. */
export function wordsToNumber(s) {
  const t = String(s || '').toLowerCase().trim();
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if (t in ONES) return ONES[t];
  const m = t.match(/^(twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)(?:[\s-](\w+))?$/);
  if (m) return TENS[m[1]] + (m[2] ? (ONES[m[2]] ?? NaN) : 0);
  return null;
}

const UNIT_S = { second: 1, sec: 1, minute: 60, min: 60, hour: 3600, hr: 3600 };

function clean(text) {
  return String(text || '').toLowerCase().replace(/[^\w:' -]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|hi|okay|ok|so|um|uh|please|can you|could you)[\s,]+)*(?:pan|pam)\b[\s,]*/, '');
}

/** Seconds a timer line asks for, or null. "set a timer for ten minutes", "twenty five minute timer",
 *  "timer for an hour and a half", "half an hour timer", "time me for 90 seconds". */
export function timerSeconds(text) {
  const t = clean(text);
  if (!/\btimer\b|\btime me\b|\bcount ?down\b/.test(t)) return null;
  if (/\b(?:cancel|stop|turn off|delete|how long|how much time|left on)\b/.test(t)) return null;
  if (/\bhalf (?:an|a) hour\b/.test(t)) return 1800;
  let total = 0, found = false;
  const re = new RegExp(`\\b(${NUM})( and (?:a )?half)?[\\s-]*(second|sec|minute|min|hour|hr)s?\\b( and (?:a )?half)?`, 'g');
  for (const m of t.matchAll(re)) {
    const n = wordsToNumber(m[1]);
    if (n === null || Number.isNaN(n)) continue;
    const unit = UNIT_S[m[3]];
    total += n * unit + (m[2] || m[4] ? unit / 2 : 0);
    found = true;
  }
  if (!found || total <= 0 || total > 24 * 3600) return null;
  return Math.round(total);
}

/** "Stop the timer", "cancel my alarm", "turn the timer off". */
export function stopAsk(text) {
  const t = clean(text);
  return /\b(?:stop|cancel|turn off|kill|end|delete|dismiss|remove|clear)\b[^.?!]{0,20}\b(?:timers?|alarms?)\b|\b(?:timers?|alarms?)\b[^.?!]{0,10}\b(?:off|stop)\b/.test(t)
    && !/\b(?:didn'?t|did not|don'?t|never|how (?:do|can) i)\b/.test(t);
}

/** A clock time on the line: { hour (0-23), minute } or null. "six thirty", "7:15 pm", "seven",
 *  "half past six", "quarter to eight". The day part ("am", "in the morning") is used when said. */
export function clockTime(text, now = new Date()) {
  const t = clean(text);
  let h = null, mi = 0;
  let m;
  if ((m = t.match(/\b(\d{1,2}):(\d{2})\b/))) { h = Number(m[1]); mi = Number(m[2]); }
  else if ((m = t.match(new RegExp(`\\bhalf past (${NUM})\\b`)))) { h = wordsToNumber(m[1]); mi = 30; }
  else if ((m = t.match(new RegExp(`\\bquarter past (${NUM})\\b`)))) { h = wordsToNumber(m[1]); mi = 15; }
  else if ((m = t.match(new RegExp(`\\bquarter to (${NUM})\\b`)))) { h = wordsToNumber(m[1]) - 1; mi = 45; }
  else if ((m = t.match(new RegExp(`\\b(?:at|for|to|by) (${NUM})(?: (${NUM}|o'?clock|oh (${NUM})))?\\b`)))) {
    h = wordsToNumber(m[1]);
    if (m[3]) mi = wordsToNumber(m[3]);
    else if (m[2] && !/clock/.test(m[2])) mi = wordsToNumber(m[2]);
  }
  if (h === null || Number.isNaN(h) || mi === null || Number.isNaN(mi) || h > 23 || mi > 59) return null;
  const pm = /\b(?:pm|p m|in the (?:afternoon|evening)|tonight|at night)\b/.test(t);
  const am = /\b(?:am|a m|in the morning)\b/.test(t);
  if (pm && h < 12) h += 12;
  else if (am && h === 12) h = 0;
  else if (!am && !pm && h <= 12) {
    // No day part said: the next time that clock shows it. 7 at 16:00 is 7 in the evening; an
    // alarm to wake up is the morning.
    const wake = /\bwake\b/.test(t);
    if (!wake) {
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const h12 = h === 12 ? 0 : h;
      if (h12 * 60 + mi <= nowMin && (h12 + 12) * 60 + mi > nowMin) h = h12 + 12;
      else h = h12;
    } else if (h === 12) h = 0;
  }
  return { hour: h, minute: mi };
}

/** An alarm line: { hour, minute, label } or null. */
export function alarmAsk(text, now = new Date()) {
  const t = clean(text);
  const isAlarm = /\balarm\b/.test(t) && /\b(?:set|make|put|need|want|give me|create|add|for|at)\b/.test(t) && !/\b(?:cancel|stop|turn off|delete|what time|when is)\b/.test(t);
  const wake = /\bwake me(?: up)?\b/.test(t);
  if (!isAlarm && !wake) return null;
  const c = clockTime(t, now);
  if (!c) return null;
  return { ...c, label: wake ? 'Wake up' : 'ΠAN alarm' };
}

/** A reminder line: { hour, minute, label } for a time, { place } for a place, or null. */
export function reminderAsk(text, now = new Date()) {
  const t = clean(text);
  const m = t.match(/\bremind me (?:to |that |about )?(.+)$/);
  if (!m) return null;
  const rest = m[1];
  if (/\bwhen (?:i|we) (?:get|arrive|am|reach|leave)\b|\bat (?:home|work|the office)\b/.test(rest)) return { place: true, what: rest };
  const c = clockTime(rest, now);
  if (!c) return null;
  const what = rest.replace(/\b(?:at|by)\s.*$/, '').trim();
  return { ...c, label: what ? what.charAt(0).toUpperCase() + what.slice(1) : 'Reminder' };
}

export function sayLength(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const parts = [];
  if (h) parts.push(`${h} ${h === 1 ? 'hour' : 'hours'}`);
  if (m) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`);
  if (sec) parts.push(`${sec} ${sec === 1 ? 'second' : 'seconds'}`);
  return parts.join(' and ');
}
export function sayClock({ hour, minute }) {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${minute ? ':' + String(minute).padStart(2, '0') : ''} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * The turn's result for a timer, alarm or timed reminder, or null when the line is not one.
 * Only on a phone (the clock app is the phone's).
 */
export function timerTurn(text, context = {}, now = new Date()) {
  if (context.source === 'dashboard' || !String(context.source || '').startsWith('phone')) return null;
  // "Stop the timer": while one rings, the ringing path stops it (ringing.js). A timer still
  // counting down cannot be cancelled by another app on Android, so ΠAN says so. The voice model
  // said "Done. Timers are now off." and then "I did." when he said it hadn't (Nov 28).
  if (stopAsk(text)) {
    if (context.ringingNow) return null;
    return { intent: 'query', addressed: 1, importance: 0.4, reason: 'timer_stop_running',
      response: /\balarm/.test(clean(text))
        ? "I can't cancel an alarm before it rings yet. Turn it off in the clock app. When it rings, I can stop it."
        : "I can't cancel a timer that's still counting down; Android doesn't let me. Tap it in the clock app. When it rings, I can stop it." };
  }
  const secs = timerSeconds(text);
  const alarm = secs ? null : alarmAsk(text, now);
  const remind = secs || alarm ? null : reminderAsk(text, now);
  if (!secs && !alarm && !remind) return null;
  if (remind?.place) {
    return { intent: 'query', addressed: 1, importance: 0.4, reason: 'reminder_by_place',
      response: "I can't do reminders by place yet. Give me a time and I'll set it." };
  }
  const bench = /-bench$/.test(String(context.device_id || ''));
  const build = bench ? null : appBuildOn(context.device_id);
  if (!bench && build && build.code < TIMER_MIN_CODE) {
    return { intent: 'query', addressed: 1, importance: 0.4, reason: 'timer_old_app',
      response: `I can set that once the ΠAN app on this phone is updated to ${TIMER_MIN_NAME}; it has ${build.name || 'an older build'}. Nothing is set yet.` };
  }
  if (secs) {
    return { intent: 'device', addressed: 1, importance: 0.5, query: String(secs),
      response: `Timer set for ${sayLength(secs)}.`,
      actions: [{ target: 'device', device_type: 'phone', type: 'set_timer', args: { seconds: String(secs) } }] };
  }
  const a = alarm || remind;
  return { intent: 'device', addressed: 1, importance: 0.5, query: sayClock(a),
    response: remind ? `I'll remind you at ${sayClock(a)}: ${a.label.toLowerCase()}.` : `Alarm set for ${sayClock(a)}.`,
    actions: [{ target: 'device', device_type: 'phone', type: 'set_alarm', args: { hour: String(a.hour), minute: String(a.minute), label: a.label } }] };
}

// The screen report (board 1230, the owner Dec 5 2026, in the car): the voice says the short answer and
// the phone or car screen shows the whole thing (a list, a table, steps) under that turn.
//
// The smart model decides when a report helps: after its spoken reply it may write a line with only
// [SHOW] and then the report in markdown (reply-size.js SHOW). The spoken stream ends at the bracket
// as before (router.js plainAsReply), so the voice never reads the report; the rest of the model's
// output is read in the background and the report goes to the device as a note of type 'report'
// (phone-notes.js), which the app shows as a card under the turn (app 0.5.104+). Only a device that
// says it can show one (can_report in /query/stream) is ever asked for one, so older apps and devices
// with no screen get exactly the prompt they had.
//
// Parsing the marker is all the code does; the model alone decides whether there is a report.

import { addNote } from './phone-notes.js';

export const REPORT_MAX = 6000;     // characters kept; a longer report is cut at a line end
export const REPORT_KEEP_MS = 10 * 60_000;

/** Pure: the report in what came after the spoken reply, or '' when there is no [SHOW] block. */
export function reportFrom(rest) {
  const s = String(rest || '');
  const m = s.match(/\[\s*show\s*\]/i);
  if (!m) return '';
  let md = s.slice(m.index + m[0].length);
  md = md.replace(/\[\s*\/\s*show\s*\][\s\S]*$/i, '');   // an end tag, and anything after it
  md = md.replace(/^\s*```(?:markdown|md)?\s*\n/i, '').replace(/\n\s*```\s*$/, '');   // a fence around it
  md = md.trim();
  if (md.length > REPORT_MAX) {
    const cut = md.lastIndexOf('\n', REPORT_MAX);
    md = md.slice(0, cut > REPORT_MAX / 2 ? cut : REPORT_MAX).trimEnd();
  }
  return md;
}

/**
 * Pure: whether a bracket tag at the very start of a reply is [SHOW]. null while too few characters
 * have come to tell (the same shape as floor-hold.js isWait).
 */
export function startsWithShow(head) {
  const t = String(head || '').replace(/^[\s"]+/, '');
  if (!t) return null;
  if (t[0] !== '[') return false;
  const close = t.indexOf(']');
  if (close < 0) return t.length < 12 ? null : false;
  return t.slice(1, close).trim().toUpperCase() === 'SHOW';
}

/**
 * Pure: something to say when the model put everything on the screen and said nothing first: the
 * report's first plain line, without markdown, one sentence.
 */
export function spokenFromReport(md) {
  for (const raw of String(md || '').split('\n')) {
    const line = raw.replace(/^\s*(?:#+|[-*+]|\d+[.)]|>|\|)\s*/, '').replace(/[*_`|#]/g, '').trim();
    if (!line || /^[-:\s|]+$/.test(line)) continue;
    const m = line.match(/^.*?[.!?](?=\s|$)/);
    return (m ? m[0] : line).slice(0, 200);
  }
  return '';
}

/**
 * Send a turn's report to the device that asked (a note of type 'report'). A bench device keeps
 * nothing: its report is only logged and timed. Never throws.
 */
export function sendReport(context, md, { record = () => {}, now = Date.now() } = {}) {
  try {
    const text = String(md || '').trim();
    if (!text) return null;
    const device = String(context?.report_device || context?.device_id || '');
    console.log(`[screen-report] ${text.length} chars for the screen of ${device || 'the asking device'}`);
    try { record({ turn: context?.turn_id, device: context?.device_id, stage: 'report', chars: text.length }); } catch {}
    if (/-bench$/.test(device) || context?.bench) return { bench: true, chars: text.length };
    return addNote({ type: 'report', title: 'ΠAN', body: text, data: { turn: context?.turn_id || null } },
      { toUser: context?.report_user || 1, toDevice: device || null, keepMs: REPORT_KEEP_MS, now });
  } catch (e) {
    console.warn('[screen-report] not sent:', e.message);
    return null;
  }
}

// recent-talk.js: the whole recent talk on his phone, for the smart model (board 1397, the owner Dec 12:
// ΠAN must always be able to read the whole recent chat and never say it cannot see what is there).
// The smart model got only the last 6 lines the phone sent with the turn, and the phone sets its list
// aside after a quiet gap, so a Greek talk from 20 minutes before was gone and the model said so five
// times. The phone posts every line, interpreted ones too (POST /api/v1/history, events
// 'conversation_turn'); this reads those for his device over the last minutes, oldest first, the newest
// kept when it is too long.

import { all } from './db.js';

export const TALK_MINUTES = 30;
export const TALK_CHARS = 9000;

/** Rows {data, created_at} -> lines "[14:02] He: ...", oldest first, at most maxChars (newest kept). */
export function talkLines(rows, { maxChars = TALK_CHARS } = {}) {
  const out = [];
  for (const r of rows || []) {
    let d; try { d = JSON.parse(r.data); } catch { continue; }
    const text = String(d?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const who = /^(user|he)$/i.test(String(d.role)) ? 'He' : 'ΠAN';
    const at = String(r.created_at || '').slice(11, 16);
    out.push(`${at ? `[${at}] ` : ''}${who}: ${text}`);
  }
  let total = 0, i = out.length;
  while (i > 0 && total + out[i - 1].length + 1 <= maxChars) { total += out[i - 1].length + 1; i--; }
  return out.slice(i).join('\n');
}

/** His device's talk over the last minutes, as a block for the smart model ('' when none). */
export function talkBlock({ device = '', minutes = TALK_MINUTES } = {}) {
  if (!device) return '';
  try {
    const rows = all(`SELECT data, created_at FROM events WHERE event_type = 'conversation_turn' AND session_id = :d
      AND created_at >= datetime('now', 'localtime', :ago) ORDER BY id`, { ':d': device, ':ago': `-${Number(minutes) | 0} minutes` });
    const lines = talkLines(rows);
    return lines ? `The whole talk on his phone in the last ${minutes} minutes, every line as it was kept, oldest first (interpreted lines too: his words in the language he spoke and ΠAN's translation). When he asks about something said in it, read it here; do not say you cannot see it:\n${lines}` : '';
  } catch { return ''; }
}

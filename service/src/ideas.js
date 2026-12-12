// The idea catcher (board 1251, the owner Dec 5 and Dec 9 2026): a mod he turns on in Settings >
// Mods. When a talk of his has ended, his own smart model reads his lines for ideas he gave for ΠAN
// itself (a new feature, a change, a fix) and they wait in a list in the app, each with Keep or Drop.
// A kept idea goes to the ΠAN thread, which checks it against the board and adds it if it is new.
// Only at scrub level 'off' (his own Claude reads his lines as they are); nothing is sent anywhere
// else. Other people's ideas (their ΠAN asks them first, paid through the Data Dividend when used)
// come later, from their own hubs.
import { all, get, run, insert } from './db.js';

export const QUIET_MS = 10 * 60_000;     // a talk counts as ended after this long with no line
export const EVERY_MS = 10 * 60_000;
const MAX_LINES = 120;

let ready = false;
function ensure() {
  if (ready) return;
  run(`CREATE TABLE IF NOT EXISTS ideas (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, idea TEXT NOT NULL,
    said TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', sent_at INTEGER)`);
  ready = true;
}
const setting = (k, d = '') => { try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': k })?.value ?? d).replace(/^"|"$/g, '').trim(); } catch { return d; } };
const setSetting = (k, v) => run(`INSERT OR REPLACE INTO settings (key, value) VALUES (:k, :v)`, { ':k': k, ':v': String(v) });

export const catcherOn = () => setting('idea_catcher', 'off').toLowerCase() === 'on';
export function setCatcher(on) { setSetting('idea_catcher', on ? 'on' : 'off'); return catcherOn(); }

/** Pure: the ideas in the smart model's reply, or []. */
export function ideasFrom(reply) {
  const t = String(reply || '');
  const a = t.indexOf('['), b = t.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  try {
    return JSON.parse(t.slice(a, b + 1)).map((x) => ({ idea: String(x?.idea || '').trim().slice(0, 400), said: String(x?.said || '').trim().slice(0, 300) }))
      .filter((x) => x.idea.length >= 8).slice(0, 10);
  } catch { return []; }
}

export function ideaPrompt(lines) {
  return ['He is building ΠAN, his own personal AI, and talks to it by voice. Below are his lines from one talk, oldest first.',
    'List the ideas he gave for ΠAN itself: a new feature, a change to how it works, or a fix. Only ideas he gave, not questions he asked or complaints with no idea in them.',
    'Reply with only a JSON array: [{"idea": "the idea in one plain sentence", "said": "his own words for it, short"}]. Reply [] when there is none.',
    '', lines.map((l) => `- ${l}`).join('\n')].join('\n');
}

/** Reads finished talks for ideas. Never throws. ask(prompt) -> reply text. */
export async function catchIdeas({ now = Date.now(), ask = null } = {}) {
  try {
    if (!catcherOn()) return 0;
    const { scrubLevel } = await import('./scrub-level.js');
    if (scrubLevel() !== 'off') return 0;
    ensure();
    const cursor = Number(setting('ideas_cursor', '0')) || 0;
    const rows = all(`SELECT id, at, his FROM talk_turns WHERE person = 1 AND id > :c ORDER BY id LIMIT ${MAX_LINES}`, { ':c': cursor });
    if (!rows.length || now - rows[rows.length - 1].at < QUIET_MS) return 0;   // still talking, or nothing new
    const lines = rows.map((r) => String(r.his || '').trim()).filter((l) => l.split(/\s+/).length >= 4);
    setSetting('ideas_cursor', rows[rows.length - 1].id);
    if (!lines.length) return 0;
    let reply = '';
    if (ask) reply = await ask(ideaPrompt(lines));
    else {
      const [{ askAI }, { smartModel }] = await Promise.all([import('./llm.js'), import('./smart-model-pick.js')]);
      reply = await askAI(ideaPrompt(lines), { model: smartModel(), caller: 'idea-catcher', maxTokens: 800, timeout: 120_000, _skipAnonymize: true });
    }
    const found = ideasFrom(reply);
    for (const f of found) insert(`INSERT INTO ideas (at, idea, said) VALUES (:a, :i, :s)`, { ':a': now, ':i': f.idea, ':s': f.said });
    if (found.length) console.log(`[ideas] ${found.length} idea(s) from his last talk wait in the app`);
    return found.length;
  } catch (e) { console.warn('[ideas]', e.message); return 0; }
}

export function listIdeas(status = 'new') { ensure(); return all(`SELECT id, at, idea, said, status FROM ideas WHERE status = :s ORDER BY id DESC LIMIT 100`, { ':s': status }); }

/** Keep or drop one. A kept idea goes to the ΠAN thread (as reports do, report-thread.js). */
export async function decideIdea(id, status) {
  ensure();
  if (!['kept', 'dropped'].includes(status)) return { ok: false, error: 'status is kept or dropped' };
  const row = get(`SELECT * FROM ideas WHERE id = :id`, { ':id': Number(id) });
  if (!row) return { ok: false, error: 'no such idea' };
  run(`UPDATE ideas SET status = :s WHERE id = :id`, { ':s': status, ':id': row.id });
  if (status !== 'kept') return { ok: true };
  const relay = await import('./thread-relay.js');
  const m = relay.matchThread(setting('reports_thread') || 'pan');
  if (!m?.ok || !m.thread) return { ok: true, sent: false, error: 'no ΠAN thread to send to' };
  const when = new Date(row.at).toISOString().slice(0, 10);
  relay.enqueueJob({ thread: m.thread, text: `An idea he gave by voice and kept in the idea catcher (${when}): ${row.idea}${row.said ? ` His words: "${row.said}"` : ''}\nCheck it against the board's tasks and goals; add it as a task only if it is new.`, source: 'idea' });
  run(`UPDATE ideas SET sent_at = :t WHERE id = :id`, { ':t': Date.now(), ':id': row.id });
  return { ok: true, sent: true };
}

let timer = null;
export function startIdeaCatcher({ every = EVERY_MS } = {}) {
  if (timer) return;
  timer = setInterval(() => { catchIdeas().catch(() => {}); }, every);
  timer.unref?.();
}

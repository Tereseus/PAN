// Which project a voice line is about, and only that project's notes for the answer (Nov 28).
// Pure: no database, no model, so the bench (evals/projects) runs the same code as the hub.
// projects.js holds the notes and the meaning vectors; this file decides with them.
//
// Why only one project: every project question sent all eight projects' notes to the answering
// model (Claude Haiku 5.5 on a Claude login), about 9,900 tokens, 2.5 to 3.9 s a turn on the hub
// (steps clock, Nov 27). A line about one project needs that project's notes, plus the "who is
// waiting" lines that name it. When no single project matches (a name in several projects, two
// projects as close in meaning), the answer gets all the notes, as before.
//
// WHAT A LINE ASKS IS DECIDED BY MEANING ONLY (Dec 2, the owner: no word lists, any language, slang).
// Until Dec 2 English patterns decided first ("who's waiting on me", "my projects", a question word
// at the start, a list of everyday words) and a name from the notes sent the line to the project path
// whatever it asked. Greek and Japanese project questions never got through (0 of 20), and "work"
// (the first word in a waiting line's brackets) sent everyday lines to a 2.7 s Claude call. Now the
// line's embedding is compared with labelled lines in 13 languages and slang (project-labels.json)
// and with the notes' own questions and their casual and other-language forms (projects.js).
// Held-out bench, 120 lines in English, slang, Greek and Japanese: 113 right, against 73 for the
// patterns. Names from the notes only pick WHICH project, never whether.

// Words of a name that must match whole, case blind; names under 3 letters are skipped.
// The assistant's own name is in every line said to it ("ΠAN hardware"), so it never counts.
// ΠAN's own parts and the assistants he talks to come up in his talk about ΠAN itself, not projects.
export const NOT_NAMES = new Set(['pan', 'πan', 'the', 'and', 'for', 'with', 'hub', 'claude', 'haiku', 'sonnet', 'opus', 'mint', 'g16',
  'agent', 'question', 'questions', 'model', 'models', 'app', 'update', 'memory', 'bench', 'thread', 'threads', 'phone']);
export function namesIn(notes) {
  // A word he says often (dropEveryday in projects.js marks it per project) is no name anywhere:
  // "work" in "Dana Reyes (work, Acme Dev)" sent everyday lines to the project path (Dec 2).
  const everyday = new Set([...notes.projects.flatMap((p) => p.everyday || []), ...(notes.everyday_names || [])].map((w) => String(w).toLowerCase()));
  const out = new Set();
  for (const p of notes.projects) {
    for (const w of p.words || []) out.add(w);
    // the capitalised words of the project's own name: "Medallion", "LLC"
    for (const w of String(p.name).split(/[^\p{L}\p{N}]+/u)) if (/^\p{Lu}/u.test(w)) out.add(w);
  }
  for (const l of [...(notes.waiting_on_owner || []), ...(notes.owner_waiting_on || [])]) {
    const m = String(l).match(/^([^(]+)\(([^,)]+)/);
    if (m) { out.add(m[1].trim()); out.add(m[2].trim()); }
  }
  return [...out].filter((w) => w.length >= 3 && !NOT_NAMES.has(w.toLowerCase()) && !everyday.has(w.toLowerCase()));
}
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const hasWord = (text, w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

function projectText(p) {
  return [p.name, p.summary, ...(p.words || []), ...(p.topics || []), ...(p.facts || []), ...(p.qa || []).flatMap((x) => [x.q, x.a])].join('\n');
}

const count = (text, w) => (String(text).match(new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'giu')) || []).length;
// The project a name belongs to: the one with it in its own name, else in its own words, else the one
// that says it at least twice as often as any other. A name in several projects alike: all of them.
function ownersOf(notes, w) {
  const inName = notes.projects.filter((p) => hasWord(p.name, w));
  if (inName.length === 1) return [inName[0].name];
  const inWords = notes.projects.filter((p) => (p.words || []).some((x) => String(x).toLowerCase() === w.toLowerCase()));
  if (inWords.length === 1) return [inWords[0].name];
  const n = notes.projects.map((p) => ({ name: p.name, n: count(projectText(p), w) })).filter((x) => x.n).sort((a, b) => b.n - a.n);
  if (n.length === 1 || (n.length > 1 && n[0].n >= 2 && n[0].n >= 2 * n[1].n)) return [n[0].name];
  return n.map((x) => x.name);
}

const CLOSE = 0.03;   // two projects this close in meaning: no single one, so all the notes

// The bars, from the held-out bench (Dec 2, evals/projects/gate_bench.mjs). A project question goes on
// to the answering model, which still says NOT_PROJECT when it is not one, so its bar is lower. A list
// is said by code with no model after it, so it needs more: "He never replied." scored 0.60 as waiting.
export const BARS = { project: { at: 0.55, over: 0.10 }, list: { at: 0.65, over: 0.10 } };
const LISTS = new Set(['waiting', 'all_projects']);

/** Per class, the mean of its k closest reference lines. refs: [{ v, cls }]. Sorted best first. */
export function classScores(v, refs, { k = 3, cos } = {}) {
  const by = new Map();
  for (const r of refs) { const s = cos(v, r.v); const a = by.get(r.cls); if (a) a.push(s); else by.set(r.cls, [s]); }
  return [...by].map(([cls, ss]) => { ss.sort((a, b) => b - a); const top = ss.slice(0, k); return { cls, s: top.reduce((a, b) => a + b, 0) / top.length }; })
    .sort((a, b) => b.s - a.s);
}

/**
 * What a line is: null (not a project line), { list: 'waiting' | 'all_projects' }, or { why, hits,
 * waitingHit } where hits are the names of the projects it points at.
 * score(text) is async and gives { classes: [{ cls, s }] best first, projects: [{ project, score }] }
 * (classScores against the labelled lines and the notes' questions), or null.
 */
export async function routeProject(notes, text, { score } = {}) {
  const t = String(text || '').trim();
  if (!t || t.length > 300 || !notes?.projects?.length || !score) return null;
  const sc = await score(t);
  const top = sc?.classes?.[0];
  if (!top || top.cls === 'other') return null;
  const other = sc.classes.find((x) => x.cls === 'other')?.s ?? 0;
  const bar = LISTS.has(top.cls) ? BARS.list : BARS.project;
  if (top.s < bar.at || top.s - other < bar.over) return null;
  if (LISTS.has(top.cls)) return { list: top.cls, why: `meaning:${top.cls}:${top.s.toFixed(2)}` };
  const waitingLines = [...(notes.waiting_on_owner || []), ...(notes.owner_waiting_on || [])];
  const names = namesIn(notes).filter((w) => hasWord(t, w));
  let hits = [...new Set(names.flatMap((w) => ownersOf(notes, w)))];
  if (!hits.length && sc.projects?.length) {
    const best = Math.max(...sc.projects.map((x) => x.score));
    hits = sc.projects.filter((x) => x.score >= best - CLOSE).map((x) => x.project);
  }
  return { why: `meaning:project:${top.s.toFixed(2)}${names.length ? ` name:${names[0]}` : ''}`, hits,
    waitingHit: names.some((w) => waitingLines.some((l) => hasWord(l, w))) };
}

/** The notes the answer reads: one project and the waiting lines that name it, else all of them. */
export function focusNotes(notes, text, route) {
  const hits = [...new Set(route?.hits || [])];
  if (hits.length !== 1) return { notes, scope: 'all' };
  const p = notes.projects.find((x) => x.name === hits[0]);
  if (!p) return { notes, scope: 'all' };
  // Who waits on whom about this project: the lines naming one of its own words or names, so a
  // question about the screens keeps "Tess (Brightpanel, screens) waits on you ..." whatever
  // language it was asked in.
  const own = [...(p.words || []), ...String(p.name).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4)];
  const about = (l) => own.some((w) => hasWord(l, w));
  const wo = (notes.waiting_on_owner || []).filter(about), ow = (notes.owner_waiting_on || []).filter(about);
  return {
    notes: { ...notes, projects: [p], waiting_on_owner: wo, owner_waiting_on: ow },
    scope: wo.length || ow.length ? 'one+waiting' : 'one',
  };
}

export function renderNotes(n) {
  const out = [];
  if (n.waiting_on_owner?.length) out.push('WAITING ON YOU:', ...n.waiting_on_owner.map((l) => '- ' + l), '');
  if (n.owner_waiting_on?.length) out.push('YOU ARE WAITING ON:', ...n.owner_waiting_on.map((l) => '- ' + l), '');
  for (const p of n.projects || []) {
    out.push(`PROJECT: ${p.name}`, p.summary || '', ...(p.facts || []).map((f) => '- ' + f));
    for (const q of p.qa || []) out.push(`Q: ${q.q}`, `A: ${q.a}`);
    out.push('');
  }
  return out.join('\n');
}

export function answerPrompt(notes, q, writtenAt = notes.written_at) {
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return `Today is ${today}. You are ΠAN, the person's voice assistant. Answer from these project notes only (written ${writtenAt}). Only if the question is about something else entirely (the weather, the time, the news, his phone, a general question), reply with only: NOT_PROJECT
If it is about something in these notes, answer it, even when the notes lack the exact answer: then say you don't know that and give what the notes do say ("the notes don't give a deadline; filing is planned after December 22"). Never add anything the notes do not say. Answer the way you would say it out loud: one to three short sentences, the answer first, no lists, no markdown.

Project notes:
${renderNotes(notes)}

He asks: "${q}"
Your answer:`;
}

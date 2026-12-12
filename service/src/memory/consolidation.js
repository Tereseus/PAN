// PAN Memory Consolidation — extracts memories from session events
//
// After each session (or periodically), processes recent events and
// extracts episodic memories, semantic facts, and procedural patterns.
// Uses LLM for deep extraction, with heuristic fallback.

import { all, get, run as dbRun, logEvent } from '../db.js';
import { claude } from '../claude.js';
import * as episodic from './episodic.js';
import * as semantic from './semantic.js';
import * as procedural from './procedural.js';
// Dream promotes only his own words and ΠAN's own, never text from someone else (outside-text.js).
import { isOwnEvent, wrapOutside, outsideId } from '../outside-text.js';
// A fact is kept only when the model quotes the owner's own words and code finds the quote (board 1102).
import { quoteIsHis, quoteCheckMode } from './things.js';

// ── Where a memory came from (board 1102 step 6, Dec 10) ──────────────────────────────────────
// Every fact keeps the event it stands on, the quote, and whose words those are; every episode keeps
// the events it was made from. Before, facts and episodes held no event id at all, so nothing could
// say later whether a fact was his own words, his thread's report, or text that only passed by.
// Columns added here the way the other tables add theirs (ALTER TABLE in a try).
let _provenance = false;
export function ensureProvenance() {
  if (_provenance) return;
  _provenance = true;
  for (const [table, col] of [['semantic_facts', 'source TEXT'], ['semantic_facts', 'source_event INTEGER'], ['semantic_facts', 'quote TEXT'], ['episodic_memories', 'source_events TEXT']]) {
    try { dbRun(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch {}
  }
}

/**
 * Whose words an event row holds: { his, thread, from }. his: the owner's own words (a typed prompt,
 * or the line he said, never ΠAN's answer to it); thread: a thread's report. from: 'he', 'he_unsure'
 * (a spoken line voice ID could not tell was his), 'thread', or 'synced:<hub>' for a row that came
 * from another of his hubs (routes/sync.js import).
 */
export function wordsOf(e) {
  let d = {};
  try { d = typeof e?.data === 'string' ? JSON.parse(e.data) : (e?.data || {}); } catch {}
  const synced = d._sync_source_org ? `synced:${String(d._sync_source_org).slice(0, 40)}` : '';
  if (e?.event_type === 'UserPromptSubmit') return { his: String(d.prompt || ''), from: synced || 'he' };
  if (e?.event_type === 'RouterCommand') return { his: String(d.text || ''), from: synced || (d.voice_his === true ? 'he' : 'he_unsure') };
  if (e?.event_type === 'Stop') return { thread: String(d.last_assistant_message || ''), from: 'thread' };
  return {};
}

/**
 * The model's facts checked against the events they were taken from (pure). A fact stays only when
 * its quote is found, word for word, in the owner's own words of the event it names (or, when it
 * names none or the wrong one, of any event in the batch), or in a thread's report; a thread's report
 * never says what he likes or wants (user_preference). Kept facts get source, sourceEvent and quote.
 * keep: nothing is taken out (observe), unbacked facts get source 'none'.
 */
export function checkFactQuotes(facts, events, { keep = false } = {}) {
  const byId = new Map((events || []).map((e) => [Number(e.id), e]));
  const find = (quote, e) => {
    if (!e) return null;
    const w = wordsOf(e);
    if (w.his && quoteIsHis(quote, w.his)) return w.from;
    if (w.thread && quoteIsHis(quote, w.thread)) return 'thread';
    return null;
  };
  const kept = [], dropped = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    let ev = byId.get(Number(f?.event));
    let source = find(f?.quote, ev);
    if (!source) for (const e of events || []) { if ((source = find(f?.quote, e))) { ev = e; break; } }
    if (source === 'thread' && f?.category === 'user_preference') source = null;
    if (source) kept.push({ ...f, source, sourceEvent: Number(ev.id), quote: String(f.quote).slice(0, 200) });
    else { dropped.push(f); if (keep) kept.push({ ...f, source: 'none' }); }
  }
  return { kept, dropped };
}

/** The event ids an episode names that are in the batch, as a JSON list, or null. */
function episodeSources(ep, ids) {
  const list = (Array.isArray(ep?.events) ? ep.events : []).map(Number).filter((n) => ids.has(n));
  return list.length ? JSON.stringify([...new Set(list)].slice(0, 40)) : null;
}

// Heuristic patterns for extracting facts without LLM
// Extract episodes and facts from recent events using heuristics
function heuristicExtract(events) {
  const episodes = [];
  const facts = [];

  for (const e of events) {
    if (!isOwnEvent(e)) continue;   // a screen, a photo, another voice: never a memory of his
    let data = {};
    try { data = JSON.parse(e.data); } catch { continue; }

    // Extract user prompts as potential episodes
    if (e.event_type === 'UserPromptSubmit') {
      const prompt = data.prompt || '';
      if (prompt.length < 20 || prompt.startsWith('{')) continue;

      // REGEX FACT EXTRACTION REMOVED 2026-09-01. Do not reinstate it.
      //
      // The patterns were unanchored -- /don't\s+(.+)/i fires on "don't"
      // ANYWHERE in an utterance and (.+) swallows the rest of the line. So
      // "I don't know what the fuck it was. So there are video models..." was
      // stored as a user preference, mid-sentence and meaningless.
      //
      // Measured before removal: 7,285 of 10,996 semantic_facts came from these
      // regexes, heavily duplicated -- the same mangled capture stored 41 times,
      // another 24 times, and one was a test fixture ("to buy groceries this
      // weekend" -> expected: [reminder, task, personal]) filed as a real
      // preference. Every row was embedded, so all of it competed with real
      // content in every semantic search.
      //
      // A regex over conversational speech cannot tell "never restart without
      // asking" (a rule) from "I never got that to work" (not one). llmExtract
      // can, and does: it produces things like
      //   scan_targets | scales_at | N^1.7
      //   User | has_allergy | peanuts
      // Extracting nothing when the LLM does not run beats extracting noise.
    }

    // Extract voice commands as episodes
    if (e.event_type === 'RouterCommand') {
      const q = data.text || '';
      const a = data.result || data.response_text || '';
      if (q.length > 10) {
        const importance = data.error ? 0.7 : 0.4;
        episodes.push({
          summary: `Voice: ${q.slice(0, 150)}`,
          detail: a.slice(0, 300),
          type: 'voice',
          outcome: data.error ? 'failure' : 'success',
          importance,
          sessionId: e.session_id,
          events: [e.id],
        });
      }
    }

    // Extract errors as high-importance episodes
    if (e.event_type === 'Stop' && data.stop_reason === 'error') {
      episodes.push({
        summary: `Error: ${(data.error || data.last_assistant_message || '').slice(0, 150)}`,
        detail: data.last_assistant_message?.slice(0, 300) || '',
        type: 'error',
        outcome: 'failure',
        importance: 0.8,
        sessionId: e.session_id,
        events: [e.id],
      });
    }
  }

  return { episodes, facts };
}

// Deep extraction using LLM — finds things heuristics miss
async function llmExtract(events) {
  // Build event summary for LLM
  const entries = [];
  const oid = outsideId();
  for (const e of events) {
    if (!isOwnEvent(e)) continue;   // a screen, a photo, another voice: never a memory of his
    let data = {};
    try { data = JSON.parse(e.data); } catch { continue; }

    let text = null;
    if (e.event_type === 'RouterCommand') {
      text = `Voice Q: ${data.text || ''} → A: ${(data.result || data.response_text || '').slice(0, 200)}`;
    } else if (e.event_type === 'UserPromptSubmit') {
      const p = data.prompt || '';
      if (p.length >= 20 && !p.startsWith('{')) text = `User: ${p.slice(0, 300)}`;
    } else if (e.event_type === 'Stop') {
      const m = data.last_assistant_message || '';
      // A thread's report may quote a page or an email: it goes in marked (outside-text.js).
      if (m.length >= 30) text = `Claude: ${wrapOutside(m.slice(0, 300), 'his thread', { id: oid })}`;
    }
    // The event's number goes with it: a fact names the event it stands on (board 1102).
    if (text) entries.push(`[#${e.id} ${e.created_at}] ${text}`);
  }

  if (entries.length < 3) return { episodes: [], facts: [], procedures: [] };

  const context = entries.slice(0, 80).join('\n');

  const prompt = `You are PAN's memory consolidation system. Extract structured memories from these recent events.

EVENTS:
${context}

Extract and return a JSON object with three arrays:

{
  "episodes": [
    {"summary": "brief what happened", "detail": "more context", "type": "interaction|task|error|observation", "outcome": "success|failure|partial", "importance": 0.0-1.0, "participants": ["Person Name"], "events": [the # numbers of the events it comes from]}
  ],
  "facts": [
    {"subject": "entity", "predicate": "relationship", "object": "value", "description": "natural language", "category": "user_preference|domain_knowledge|codebase|process|tool", "confidence": 0.0-1.0, "event": the # number of the event it comes from, "quote": "3 to 12 words copied exactly from that event"}
  ],
  "procedures": [
    {"name": "procedure name", "description": "what it does", "triggerPattern": "when to use it", "steps": [{"action": "step description"}]}
  ]
}

Rules:
- Episodes: only meaningful interactions, not routine status checks
- Facts: corrections ("no, actually X"), preferences ("I want X"), domain knowledge ("X uses Y")
- Every fact quotes the event it comes from, word for word: the owner's own words (a User line, or a Voice Q before the arrow), or a Claude line. A Claude line is what an assistant reported, never what the owner likes or wants. Leave out a fact you cannot quote.
- Procedures: multi-step patterns that were repeated or explicitly taught
- Importance: errors=0.7+, corrections=0.8+, routine=0.3-0.5
- Participants: real people involved in or discussed during the episode, e.g. colleagues, friends, family, named third parties. Use the name as written. Use [] when nobody is named. NEVER include the user themself, PAN, Claude, an AI model, a company, a tool, or a service name.
- Be selective — only extract what's worth remembering long-term
- Return ONLY the JSON object, no other text`;

  try {
    const result = await claude(prompt, { maxTokens: 2000, timeout: 45000, caller: 'consolidation' });
    return JSON.parse(result);
  } catch (err) {
    console.error('[PAN Memory] LLM extraction failed:', err.message);
    return { episodes: [], facts: [], procedures: [] };
  }
}

// Task reconciliation — cross-reference session activity against open tasks
// and auto-mark tasks as done/in_progress when evidence supports it
async function reconcileTasks(events) {
  // Build summary of what happened in recent events
  const entries = [];
  for (const e of events) {
    let data = {};
    try { data = JSON.parse(e.data); } catch { continue; }
    if (e.event_type === 'UserPromptSubmit' && data.prompt) {
      entries.push(`User: ${data.prompt.slice(0, 300)}`);
    } else if (e.event_type === 'Stop' && data.last_assistant_message) {
      entries.push(`Claude: ${data.last_assistant_message.slice(0, 300)}`);
    }
  }
  if (entries.length < 2) return { updated: 0 };

  // Fetch all open tasks (todo + in_progress) across all projects via DB directly
  let openTasks;
  try {
    openTasks = all(
      `SELECT t.id, t.title, t.status, t.description, p.name as project_name, m.name as milestone_name
       FROM project_tasks t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN project_milestones m ON m.id = t.milestone_id
       WHERE t.status IN ('todo', 'in_progress')
       ORDER BY t.priority DESC LIMIT 200`
    );
  } catch (err) {
    console.error('[PAN Tasks] Failed to fetch open tasks:', err.message);
    return { updated: 0 };
  }

  if (openTasks.length === 0) return { updated: 0 };

  // Build task list for LLM
  const taskList = openTasks.map(t => `[id=${t.id}] ${t.title} (${t.status})`).join('\n');
  const sessionSummary = entries.slice(-40).join('\n');

  const prompt = `You are PAN's task tracker. Compare recent session activity against open tasks and identify which tasks were COMPLETED or STARTED.

OPEN TASKS:
${taskList}

RECENT SESSION ACTIVITY:
${sessionSummary}

Return a JSON array of task updates. ONLY include tasks where the session activity clearly shows the task was completed or started. Be conservative — don't mark something done unless there's clear evidence.

[
  {"task_id": 123, "new_status": "done", "reason": "brief evidence"},
  {"task_id": 456, "new_status": "in_progress", "reason": "brief evidence"}
]

Rules:
- "done" = the feature/fix is clearly implemented and working
- "in_progress" = work clearly started but not finished
- Do NOT guess — only match when the session activity directly relates to the task
- Return empty array [] if no tasks match
- Return ONLY the JSON array, no other text`;

  try {
    const result = await claude(prompt, { maxTokens: 1000, timeout: 30000, caller: 'task-reconcile' });
    const updates = JSON.parse(result);
    if (!Array.isArray(updates)) return { updated: 0 };

    let updated = 0;
    for (const u of updates) {
      if (!u.task_id || !u.new_status) continue;
      if (!['done', 'in_progress'].includes(u.new_status)) continue;

      try {
        const existing = get("SELECT * FROM project_tasks WHERE id = :id", { ':id': u.task_id });
        if (!existing) continue;
        if (existing.status === 'done') continue; // already done, skip

        const updates = ["status = :status"];
        const params = { ':id': u.task_id, ':status': u.new_status };
        if (u.new_status === 'done') {
          updates.push("completed_at = datetime('now','localtime')");
        }
        dbRun(`UPDATE project_tasks SET ${updates.join(', ')} WHERE id = :id`, params);

        updated++;
        console.log(`[PAN Tasks] Auto-updated task ${u.task_id} → ${u.new_status}: ${u.reason}`);
        logEvent('system-task-reconcile', 'TaskAutoUpdate', {
          task_id: u.task_id,
          new_status: u.new_status,
          reason: u.reason,
          previous_status: existing.status,
        });
      } catch (err) {
        console.error(`[PAN Tasks] Failed to update task ${u.task_id}:`, err.message);
      }
    }

    if (updated > 0) {
      console.log(`[PAN Tasks] Reconciled ${updated} tasks from session activity`);
    }
    return { updated };
  } catch (err) {
    console.error('[PAN Tasks] Reconciliation LLM call failed:', err.message);
    return { updated: 0 };
  }
}

// Consolidate — run after session end or periodically
const CONSOLIDATE_BATCH = 200;
let _consolidating = false;

// The steward's timer, its catch-up runs and the dream cycle can overlap, and two runs
// would read the same window and store every episode twice.
async function consolidate(opts = {}) {
  if (_consolidating) return { episodes: 0, facts: 0, procedures: 0, busy: true };
  _consolidating = true;
  try {
    return await consolidateWindow(opts);
  } finally {
    _consolidating = false;
  }
}

async function consolidateWindow({ since = null, useLLM = true } = {}) {
  // Track consolidation window properly — use a dedicated marker, not episodic_memories timestamp
  // This prevents re-processing the same events when no episodes were stored.
  // The window starts where the last run's events ended (`until`), not at the run's own time:
  // a run takes at most CONSOLIDATE_BATCH events, and starting the next one at "now" dropped
  // the rest of a busy window for good (2026-11-04).
  const lastConsolidation = get("SELECT created_at AS t, json_extract(data, '$.until') AS until FROM events WHERE event_type = 'ConsolidationRun' ORDER BY id DESC LIMIT 1");
  const sinceTime = since || lastConsolidation?.until || lastConsolidation?.t || new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);

  // `+event_type` keeps the planner on idx_events_created. Without sqlite_stat1 it
  // took idx_events_type instead and read every RouterCommand/UserPromptSubmit/Stop
  // row ever written (created_at sits after the data blob) to keep the last few
  // minutes of them: 1.2 s on the main thread, five minutes after every Craft boot
  // and again inside every evolution cycle. Now under 1 ms. (Measured 2026-11-03.)
  const events = all(
    `SELECT id, session_id, event_type, data, created_at, trust_origin FROM events
     WHERE created_at > :since
     AND +event_type IN ('RouterCommand', 'UserPromptSubmit', 'Stop', 'VisionAnalysis')
     ORDER BY created_at ASC LIMIT ${CONSOLIDATE_BATCH}`,
    { ':since': sinceTime }
  );

  if (events.length < 3) {
    console.log(`[PAN Memory] Only ${events.length} events since last consolidation — skipping`);
    return { episodes: 0, facts: 0, procedures: 0 };
  }

  console.log(`[PAN Memory] Consolidating ${events.length} events since ${sinceTime}...`);
  ensureProvenance();
  const quoteMode = quoteCheckMode();

  // Extract PER SESSION rather than over the whole batch.
  //
  // WHY: this used to pass all 200 events to one extraction pass. The heuristic
  // extractor stamps sessionId on each episode it makes, but llmExtract cannot --
  // it is handed a mixed transcript and has no provenance to return. The result,
  // measured 2026-09-01: all 504 stored episodes had session_id NULL and
  // project_id NULL, which made recall({projectId}) and every per-project or
  // per-topic view impossible. The topics were good; nothing could be filed.
  //
  // Grouping first fixes attribution AND improves extraction, because the model
  // now sees one coherent conversation instead of several interleaved ones.
  // Cost is one LLM call per active session per run rather than one per run,
  // which at 2-5 active sessions on a 6h dream cycle is negligible.
  // Only his own rows and ΠAN's own (trust_origin 'self'): a screen or photo caption, another
  // voice, a line not said to ΠAN or one the safety gate refused is never promoted. The window
  // still moves past them (`until` below reads `events`).
  const own = events.filter(isOwnEvent);
  const bySession = new Map();
  for (const e of own) {
    const k = e.session_id || '';
    if (!bySession.has(k)) bySession.set(k, []);
    bySession.get(k).push(e);
  }

  const allEpisodes = [];
  const allFacts = [];
  const allProcedures = [];

  for (const [sid, sessionEvents] of bySession) {
    const heuristic = heuristicExtract(sessionEvents);

    let llm = { episodes: [], facts: [], procedures: [] };
    if (useLLM && sessionEvents.length >= 5) {
      llm = await llmExtract(sessionEvents);
    }

    // Stamp provenance on anything that did not set it itself. episodic.store()
    // turns sessionId into project_id via the session's own cwd.
    const ids = new Set(sessionEvents.map((e) => Number(e.id)));
    const stamp = (arr) => (arr || []).map((x) => ({ ...x, sessionId: x.sessionId || sid || null, sourceEvents: episodeSources(x, ids) }));

    allEpisodes.push(...stamp(llm.episodes), ...stamp(heuristic.episodes));
    // Only facts whose quote is found in the events (board 1102 step 6). Setting quote_check
    // 'observe' only logs what would go, 'off' keeps every fact as before.
    let facts = [...(llm.facts || []), ...(heuristic.facts || [])];
    if (quoteMode !== 'off' && facts.length) {
      const { kept, dropped } = checkFactQuotes(facts, sessionEvents, { keep: quoteMode === 'observe' });
      if (dropped.length) console.log(`[PAN Memory] ${dropped.length} of ${facts.length} facts had no quote in the events${quoteMode === 'observe' ? ' (observe only, kept)' : ', left out'}`);
      facts = kept;
    }
    allFacts.push(...facts);
    allProcedures.push(...(llm.procedures || []));
  }

  // Store episodes
  let storedEpisodes = 0;
  for (const ep of allEpisodes) {
    try {
      const id = await episodic.store(ep);
      storedEpisodes++;
      if (id && ep.sourceEvents) try { dbRun(`UPDATE episodic_memories SET source_events = :s WHERE id = :id`, { ':s': ep.sourceEvents, ':id': id }); } catch {}
    } catch (err) {
      console.error('[PAN Memory] Episode store error:', err.message);
    }
  }

  // Store facts (with contradiction detection)
  let storedFacts = 0;
  for (const fact of allFacts) {
    try {
      const id = await semantic.store(fact);
      storedFacts++;
      // A near duplicate returns the fact it matched: that one gets the quote only if it had none.
      if (id && fact.source) try {
        dbRun(`UPDATE semantic_facts SET source = :s, source_event = :e, quote = :q WHERE id = :id AND source IS NULL`,
          { ':s': fact.source, ':e': fact.sourceEvent ?? null, ':q': fact.quote ?? null, ':id': id });
      } catch {}
    } catch (err) {
      console.error('[PAN Memory] Fact store error:', err.message);
    }
  }

  // Store procedures
  let storedProcs = 0;
  for (const proc of allProcedures) {
    try {
      await procedural.store(proc);
      storedProcs++;
    } catch (err) {
      console.error('[PAN Memory] Procedure store error:', err.message);
    }
  }

  // Log consolidation run so we don't re-process the same events
  logEvent('system-consolidation', 'ConsolidationRun', {
    since: sinceTime,
    until: events[events.length - 1].created_at,
    events_processed: events.length,
    episodes: storedEpisodes,
    facts: storedFacts,
    procedures: storedProcs,
  });

  // Task reconciliation — check if any open tasks were completed during this window
  let tasksUpdated = 0;
  if (useLLM && own.length >= 3) {
    try {
      const taskResult = await reconcileTasks(own);
      tasksUpdated = taskResult.updated;
    } catch (err) {
      console.error('[PAN Memory] Task reconciliation error:', err.message);
    }
  }

  console.log(`[PAN Memory] Consolidated: ${storedEpisodes} episodes, ${storedFacts} facts, ${storedProcs} procedures, ${tasksUpdated} tasks updated`);
  return { episodes: storedEpisodes, facts: storedFacts, procedures: storedProcs, tasksUpdated, more: events.length === CONSOLIDATE_BATCH };
}

export { consolidate, reconcileTasks, heuristicExtract, llmExtract };

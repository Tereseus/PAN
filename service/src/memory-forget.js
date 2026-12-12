// Memory delete takes every copy (board 1285, code audit Dec 6). Deleting a moment in the Memory tab
// removed its talk events, their search rows and photos, but the turn's sound stayed as a WAV under
// <data>/turn-audio (kept for good, turn-audio.js) with its line in the monthly index, plus its copy in
// talk sync (talk_turns, a day) and in the turn book (situation_turns, 180 days). A deleted moment
// still existed as sound. Here every one of those goes too.
//
// items: [{ turn, at (ms), text }] from the deleted talk events (their data's turn_id and text).
import { existsSync, unlinkSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getDataDir } from './platform.js';
import { turnAudioPaths } from './turn-audio.js';

const DAY = 86_400_000;
const NEAR_MS = 5 * 60_000;   // the turn book keeps the time it saw the line, not the turn id

/** Deletes the copies; returns how many of each went. Never throws. */
export function forgetTurnCopies(items = [], { dir = getDataDir(), run = null, talk = null } = {}) {
  const out = { sound: 0, index: 0, book: 0, talk: 0 };
  const list = (items || []).filter((x) => x && (x.turn || x.text));
  if (!list.length) return out;
  const turns = new Set(list.map((x) => String(x.turn || '').replace(/[^\w-]/g, '')).filter(Boolean));
  const months = new Set();
  for (const x of list) {
    const at = Number(x.at) || Date.now();
    // The sound's folder is the hub's day of the turn; a day either side covers a late write.
    for (const d of [at - DAY, at, at + DAY]) {
      const p = turnAudioPaths(x.turn, d, dir);
      months.add(p.index);
      if (!x.turn) continue;
      try { if (existsSync(p.wav)) { unlinkSync(p.wav); out.sound++; } } catch {}
    }
  }
  if (turns.size) {
    for (const f of months) {
      try {
        if (!existsSync(f)) continue;
        const lines = readFileSync(f, 'utf8').split('\n');
        const kept = lines.filter((l) => { try { return !l.trim() || !turns.has(String(JSON.parse(l).turn || '')); } catch { return true; } });
        if (kept.length < lines.length) { writeFileSync(f, kept.join('\n')); out.index += lines.length - kept.length; }
      } catch {}
    }
  }
  if (run) {
    for (const x of list) {
      if (!x.text) continue;
      const at = Number(x.at) || 0;
      try {
        const r = run('DELETE FROM situation_turns WHERE text = :x AND at BETWEEN :a AND :b', { ':x': String(x.text), ':a': at - NEAR_MS, ':b': at + NEAR_MS });
        out.book += Number(r?.changes) || 0;
      } catch {}
    }
  }
  if (talk && turns.size) { try { out.talk = talk([...turns]) || 0; } catch {} }
  return out;
}

/** The items from deleted talk events (events rows with their data as JSON text). */
export function itemsOfEvents(rows = []) {
  const out = [];
  for (const r of rows || []) {
    let d = {};
    try { d = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {}); } catch {}
    const at = Date.parse(String(r.created_at || '').replace(' ', 'T')) || Number(d.at) || 0;
    const text = d.text || d.query || d.transcript || '';
    for (const turn of [d.turn_id, d.replaces_turn].filter(Boolean)) out.push({ turn: String(turn), at, text });
    if (!d.turn_id && text) out.push({ turn: '', at, text });
  }
  return out;
}

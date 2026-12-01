#!/usr/bin/env node
// Read speeds for a bench run (board 1172): every model call inside a turn writes a `reads` row to
// voice-timing (board 1171). This sums them for a time window, so each bench's table can show reads
// warm and cold next to first word and whole reply.
//
//   node tools/reads-summary.mjs --from <ISO or ms> [--to <ISO or ms>] [--bench|--real] [--device x] [--json]
//
// Warm: some of the prompt came from the server's cache. Cold: nothing did (or the server does not
// say, Ollama). Speeds are medians over the calls; tokens are per call.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function arg(name, dflt = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : dflt;
}
const has = (name) => process.argv.includes(`--${name}`);
const toMs = (v, d) => (v == null ? d : /^\d+$/.test(v) ? +v : Date.parse(v));

export function summarize(rows) {
  const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const groups = new Map();
  for (const r of rows) {
    const who = r.server === 'hub' ? `hub ${r.slot === 1 ? 'background' : 'voice'}` : r.server === 'reader' ? `reader ${r.part || ''}`.trim() : r.server;
    const kind = r.cached > 0 ? 'warm' : 'cold';
    const k = `${who}|${r.model || ''}|${kind}`;
    if (!groups.has(k)) groups.set(k, { who, model: r.model || '', kind, n: 0, fresh: [], cached: [], read: [], write: [] });
    const g = groups.get(k);
    g.n++;
    if (r.fresh != null) g.fresh.push(r.fresh);
    if (r.cached != null) g.cached.push(r.cached);
    if (r.read_per_s) g.read.push(r.read_per_s);
    if (r.write_per_s) g.write.push(r.write_per_s);
  }
  return [...groups.values()].sort((a, b) => a.who.localeCompare(b.who) || a.kind.localeCompare(b.kind)).map((g) => ({
    server: g.who, model: g.model, kind: g.kind, calls: g.n,
    fresh_p50: med(g.fresh), cached_p50: med(g.cached), read_per_s_p50: med(g.read), write_per_s_p50: med(g.write),
  }));
}

function main() {
  const dir = arg('dir') || process.env.PAN_DATA_DIR || join(process.env.LOCALAPPDATA || '', 'PAN', 'data');
  const from = toMs(arg('from'), Date.now() - 3600_000);
  const to = toMs(arg('to'), Date.now());
  const wantBench = has('real') ? false : true;
  const device = arg('device');
  const months = new Set();
  for (let t = from; t <= to + 86400_000; t += 86400_000) { const d = new Date(Math.min(t, to)); months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
  const rows = [];
  for (const m of months) {
    const f = join(dir, `voice-timing-${wantBench ? 'bench-' : ''}${m}.jsonl`);
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.includes('"reads"')) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (r.stage !== 'reads' || r.at < from || r.at > to) continue;
      if (device && !String(r.device || '').startsWith(device)) continue;
      rows.push(r);
    }
  }
  const table = summarize(rows);
  if (has('json')) { console.log(JSON.stringify({ from, to, calls: rows.length, table })); return; }
  console.log(`Reads, ${new Date(from).toISOString()} to ${new Date(to).toISOString()}, ${rows.length} calls\n`);
  console.log('| Server | Model | Cache | Calls | Fresh tokens p50 | Cached p50 | Reads (tokens/s) p50 | Writes (tokens/s) p50 |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const t of table) console.log(`| ${t.server} | ${t.model || '-'} | ${t.kind} | ${t.calls} | ${t.fresh_p50 ?? '-'} | ${t.cached_p50 ?? '-'} | ${t.read_per_s_p50 ?? '-'} | ${t.write_per_s_p50 ?? '-'} |`);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('reads-summary.mjs')) main();

import { describe, it, expect } from 'vitest';
import { scrubSecrets, grantSearch, searchKeyLive, searchLine, toolResult, memoryMcpConfig, MEMORY_TOOL, MEMORY_TOOL_ALLOWED } from '../memory-tool.js';
import { readyArgs, readLine } from '../smart-ready.js';
import { assembleContext } from '../smart-context.js';

describe('the money and secret scrub (board 1243)', () => {
  const cases = [
    ['card 4111 1111 1111 1111 on file', '[CARD]'],
    ['card 4111-1111-1111-1111', '[CARD]'],
    ['IBAN GR16 0110 1250 0000 0001 2300 695', '[IBAN]'],
    ['account 123456789012 at the bank', '[NUMBER]'],
    ['routing 021000021', '[NUMBER]'],
    ['ssn 123-45-6789', '[ID]'],
    ['OPENROUTER_API_KEY=sk-or-v1-abcdef0123456789abcdef', '[SECRET]'],
    ['password: hunter2hunter', '[SECRET]'],
    ['the key sk-ant-oat01-AbCdEfGhIjKlMnOpQrSt was pasted', '[KEY]'],
    ['token ghp_abcdefghijklmnopqrstuvwxyz0123', '[KEY]'],
    ['aws AKIAABCDEFGHIJKLMNOP', '[KEY]'],
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'Bearer [TOKEN]'],
    ['jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4', '[TOKEN]'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----', '[PRIVATE-KEY]'],
  ];
  for (const [text, want] of cases) {
    it(`hides: ${text.slice(0, 30)}`, () => { expect(scrubSecrets(text)).toContain(want); });
  }
  it('keeps ordinary work: times, versions, ports, commits, ids, sizes in words', () => {
    const t = 'At 1796484084571 (ms) and 1796484084 (s) the app 0.5.107 on port 7781 built commit 3abcb705; task 1243 moved; 328 MB; Langkasari moved to 61000,15200; picture 584.';
    expect(scrubSecrets(t)).toBe(t);
  });
});

describe('who may search', () => {
  it('a key is live for one turn window, then not', () => {
    const k = grantSearch(1000, 500);
    expect(searchKeyLive(k, 1200)).toBe(true);
    expect(searchKeyLive(k, 1600)).toBe(false);
    expect(searchKeyLive('', 1200)).toBe(false);
    expect(searchKeyLive('made-up', 1200)).toBe(false);
  });
  it('the prompt line names the tool and its key', () => {
    const line = searchLine('Abc123xyz_-9');
    expect(line).toContain(`${MEMORY_TOOL.name} tool, key Abc123xyz_-9`);
  });
  it('only at level off, and only when given', () => {
    expect(assembleContext({ level: 'off', search: 'SEARCH' })).toContain('SEARCH');
    expect(assembleContext({ level: 'full', search: 'SEARCH' })).not.toContain('SEARCH');
    expect(assembleContext({ level: 'names', search: 'SEARCH' })).not.toContain('SEARCH');
  });
});

describe('the result the smart model reads', () => {
  it('excerpts, scrubbed, and notes', () => {
    const r = toolResult({
      notes: [{ name: 'WOE Map Creation', record: 'project, 51 maps; card 4111 1111 1111 1111' }],
      events: [{ id: 1, created_at: '2026-12-05 08:00:10', event_type: 'Stop', session_id: 'abcdef123', match: 'all words',
        data: JSON.stringify({ last_assistant_message: 'Langkasari and Liwanagan swapped places. Key OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234' }) }],
    });
    expect(r.notes[0].record).toContain('[CARD]');
    expect(r.events[0].text).toContain('Langkasari and Liwanagan swapped places');
    expect(r.events[0].text).toContain('[SECRET]');
    expect(r.events[0].text).not.toContain('sk-proj');
    expect(r.events[0]).not.toHaveProperty('session');
  });
  it('says when nothing matched', () => {
    expect(toolResult({ events: [] }).hint).toMatch(/Nothing matched/);
  });
});

describe('the kept Claude program', () => {
  it('runs with no MCP when not given one (as before)', () => {
    const a = readyArgs('claude-sonnet-5-5', 'S');
    expect(JSON.parse(a[a.indexOf('--mcp-config') + 1])).toEqual({ mcpServers: {} });
    expect(a).not.toContain('--allowedTools');
  });
  it('with the search endpoint: only it, only its one tool, still no built-in tools', () => {
    const cfg = memoryMcpConfig('http://127.0.0.1:7781');
    const a = readyArgs('claude-sonnet-5-5', 'S', { config: cfg, allowed: MEMORY_TOOL_ALLOWED });
    expect(JSON.parse(a[a.indexOf('--mcp-config') + 1])).toEqual({ mcpServers: { panmem: { type: 'http', url: 'http://127.0.0.1:7781/mcp/pan/smart' } } });
    expect(a[a.indexOf('--allowedTools') + 1]).toBe('mcp__panmem__search_memory');
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).toContain('--strict-mcp-config');
  });
  it('a new message after a search is marked, so its words are kept apart', () => {
    expect(readLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }))).toEqual({ kind: 'turn' });
  });
});

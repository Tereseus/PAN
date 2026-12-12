// PAN MCP — HTTP transport (Streamable HTTP).
//
// Mirrors the stdio mcp-server.js so the Claude desktop app, Claude in
// Chrome, Claude.ai, and Cowork can reach the same tools (past
// conversations, decisions, sessions, voice, songs, the lot) via "Add
// custom connector → Remote MCP server URL".
//
// Paste one of these:
//   Same machine:                  http://127.0.0.1:7777/mcp/pan
//   Phone/other PC over Tailscale: http://100.x.x.x:7777/mcp/pan
//   Cloud (Claude.ai, Cowork):     needs a public tunnel pointed at /mcp/pan
//
// Stateless mode (fresh McpServer per request) — matches how Claude clients
// invoke connectors (discover → call → done) and keeps the surface
// concurrent-safe without session bookkeeping.

import { Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerPanTools, PAN_MCP_INSTRUCTIONS } from '../mcp/pan-tools.js';
import { logEvent } from '../db.js';

const router = Router();

// Passive capture floor (SHIP-PLAN Phase 2): log every tool CALL a remote
// Claude makes, so even surfaces that never call pan_log_exchange leave a
// trail of what they did. Skip the high-frequency read (pan_search) and the
// richer writer (pan_log_exchange logs its own CloudExchange) to avoid noise.
const SKIP_PASSIVE_LOG = new Set(['pan_search', 'pan_log_exchange']);
function logToolCall(req) {
  try {
    const b = req.body;
    if (!b || b.method !== 'tools/call' || !b.params?.name) return;
    if (SKIP_PASSIVE_LOG.has(b.params.name)) return;
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    logEvent('mcp-remote', 'McpToolCall', {
      tool: b.params.name,
      arg_keys: Object.keys(b.params.arguments || {}),
      ua,
      ts: Date.now(),
    });
  } catch { /* never block a tool call on logging */ }
}

async function handle(req, res) {
  try {
    logToolCall(req);
    const server = new McpServer({ name: 'pan', version: '2.1.0' }, { instructions: PAN_MCP_INSTRUCTIONS });
    registerPanTools(server, {
      panBaseUrl: process.env.PAN_BASE_URL || 'http://127.0.0.1:7777',
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
    });

    res.on('close', () => {
      try { transport.close(); } catch {}
      try { server.close(); } catch {}
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error: ' + e.message },
        id: null,
      });
    }
  }
}

// His smart model's tools (memory-tool.js, board 1243): search ΠAN's memory, read only, scrubbed of
// money and secret formats, and only with a key live for one of his own turns. Since board 1250 the
// same key also works ΠAN's own acts and reads (smart-tools.js: threads, photo, timers, notes, rules,
// screens, home), each through the code the voice path already uses and its safety gate. Nothing
// else is on this endpoint.
async function handleSmart(req, res) {
  try {
    const { z } = await import('zod');
    const { MEMORY_TOOL, searchKeyLive, searchMemory, markOutside } = await import('../memory-tool.js');
    const { registerSmartTools } = await import('../smart-tools.js');
    const server = new McpServer({ name: MEMORY_TOOL.server, version: '1.1.0' });
    server.tool(MEMORY_TOOL.name,
      'Search his ΠAN memory: his Claude threads (what each did and reported), his voice talks, his notes on his things. Needs the key from the message. Short queries of distinctive words work best.',
      { q: z.string(), key: z.string(), limit: z.number().optional() },
      async ({ q, key, limit }) => {
        if (!searchKeyLive(key)) return { content: [{ type: 'text', text: 'Not available for this line.' }], isError: true };
        try {
          const r = await searchMemory(q, limit);
          // What it found is text from elsewhere: no tool acts on it this turn (smart-tools.js).
          markOutside(key, { from: ['memory search'] });
          console.log(`[memory-tool] searched: ${r.events.length} events, ${r.notes.length} notes`);
          return { content: [{ type: 'text', text: JSON.stringify(r) }] };
        } catch (e) { return { content: [{ type: 'text', text: `Search failed: ${e.message}` }], isError: true }; }
      });
    registerSmartTools(server, z);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { try { transport.close(); } catch {} try { server.close(); } catch {} });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error: ' + e.message }, id: null });
  }
}
router.post('/smart', handleSmart);
router.get('/smart', handleSmart);
router.delete('/smart', handleSmart);

router.post('/',   handle);
router.get('/',    handle);
router.delete('/', handle);

export default router;

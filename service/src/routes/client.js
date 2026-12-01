// PAN Client Routes — hub-side API for connected PAN clients.
//
// Endpoints:
//   GET  /api/v1/client/devices          List connected clients
//   POST /api/v1/client/command          Send command to a client (WS or HTTP queue)
//   GET  /api/v1/client/poll             Device polls for queued commands (HTTP fallback)
//   POST /api/v1/client/result           Device submits command result
//   GET  /api/v1/client/invite           Generate install token + instructions
//   POST /api/v1/client/heartbeat        Client heartbeat (HTTP fallback)
//   GET  /api/v1/client/status/:id       Single client status
//   POST /api/v1/client/shell            Shell exec with streaming response

import express, { Router } from 'express';
import {
  getConnectedClients,
  sendToClient,
  fireToClient,
  isClientConnected,
  createInviteToken,
  checkInviteToken,
  onShellOutput,
  approveDevice,
  denyDevice,
} from '../client-manager.js';
import { get, all, run } from '../db.js';
import { upsertDevicePresence } from '../intuition.js';
import { broadcastNotification } from '../terminal-bridge.js';
import crypto from 'crypto';
import os from 'os';
import { execSync, spawn } from 'child_process';
import { getTunnelURL } from '../cloudflare-tunnel.js';

import { saveHardware } from '../compute-store.js';
import { noteEvent, machinesNow } from '../machine-watch.js';
// Returns the best IP for a NEW device to reach this hub over LAN.
// LAN IPs (192.168.x, 10.x, 172.16-31.x) are preferred because new devices
// aren't on Tailscale yet — they must be on the same local network.
// Tailscale (100.x) is a last resort; 127.0.0.1 means nothing will work.
function getServerIP() {
  const ifaces = os.networkInterfaces();
  let lanIP = null;
  let tailscaleIP = null;
  for (const iface of Object.values(ifaces)) {
    for (const addr of (iface || [])) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('100.') && !tailscaleIP) {
        tailscaleIP = addr.address; // Tailscale — new device can't reach this
      } else if (!lanIP) {
        lanIP = addr.address; // LAN — reachable on same network
      }
    }
  }
  return lanIP || tailscaleIP || '127.0.0.1';
}

// Returns the Tailscale Funnel HTTPS hostname if Funnel is active for the given port,
// otherwise null. Funnel exposes the service publicly at https://<host>.ts.net (port 443)
// so any device on the internet can reach it — no Tailscale enrollment needed.
//
// Was sync execSync × 2 per call → 2 conhost.exe per invocation; the invite-token
// endpoint that calls this can be hit in bursts (browser auto-retries). Plus the
// `timeout: 3000` option on Windows execSync only sends SIGTERM, which tailscale.exe
// ignores during COM init, so the children orphaned. Combined with the periodic
// IP refresh and process check elsewhere, this leaked ~400 conhosts in 7 hours.
//
// Now: async spawn + hard SIGKILL timer + 60s cache so back-to-back invite
// requests share one Tailscale lookup. The funnel state changes on the order
// of human action (enabling/disabling in admin console), so a minute of
// staleness is invisible.
let _funnelCache = null; // { host, port, ts }
const FUNNEL_CACHE_TTL_MS = 60_000;
const FUNNEL_KILL_TIMER_MS = 4_000;

function _spawnTailscale(args) {
  return new Promise((resolve) => {
    let done = false;
    let proc;
    const finish = (out) => { if (done) return; done = true; try { proc?.kill('SIGKILL'); } catch {} resolve(out); };
    try {
      proc = spawn('tailscale', args, { windowsHide: true, shell: false });
      const chunks = [];
      proc.stdout?.on('data', (c) => chunks.push(c));
      proc.on('error', () => finish(null));
      proc.on('close', () => finish(Buffer.concat(chunks).toString('utf-8')));
      setTimeout(() => finish(null), FUNNEL_KILL_TIMER_MS);
    } catch { finish(null); }
  });
}

async function getTailscaleFunnelHost(port) {
  if (_funnelCache && _funnelCache.port === port &&
      Date.now() - _funnelCache.ts < FUNNEL_CACHE_TTL_MS) {
    return _funnelCache.host;
  }
  try {
    const statusRaw = await _spawnTailscale(['status', '--json']);
    if (!statusRaw) return null;
    const status = JSON.parse(statusRaw);
    const dnsName = status?.Self?.DNSName?.replace(/\.$/, ''); // strip trailing dot
    if (!dnsName) return null;

    const funnelRaw = await _spawnTailscale(['funnel', 'status']);
    if (!funnelRaw) return null;
    const isActive = funnelRaw.includes('Funnel on') || funnelRaw.includes(`${port}/`);
    const host = isActive ? dnsName : null;
    _funnelCache = { host, port, ts: Date.now() };
    return host;
  } catch {
    return null; // tailscale not installed, not running, or funnel not enabled
  }
}

const router = Router();

// ── GET /api/v1/client/devices ────────────────────────────────────────────────
// Returns all connected clients (live WS) merged with DB records.
router.get('/devices', (req, res) => {
  const live = getConnectedClients();
  const liveIds = new Set(live.map(c => c.device_id));

  // Also include recently-seen devices from DB that may be offline
  // trusted: 0 = pending, 1 = approved, -1 = denied, NULL = legacy (pre-pan-client)
  const dbDevices = all(
    `SELECT hostname, name, device_type, capabilities, client_version, online, trusted, last_seen
     FROM devices WHERE client_version IS NOT NULL
     ORDER BY last_seen DESC LIMIT 50`
  );

  // getConnectedClients() is always empty in Craft (live WS map lives in Carrier).
  // Use DB online column as source of truth — Carrier updates it via setDeviceOnline().
  // Safety net: if last_seen is > 5 minutes old, treat as offline regardless of DB flag.
  // This handles ungraceful disconnects (power-off, crash) where the WS close never fired.
  const STALE_MS = 5 * 60 * 1000;
  const dbMapped = dbDevices.map(d => {
    const ageSec = d.last_seen ? Date.now() - new Date(d.last_seen).getTime() : Infinity;
    return {
      device_id: d.hostname,
      name: d.name,
      platform: null,
      version: d.client_version,
      capabilities: JSON.parse(d.capabilities || '[]'),
      online: d.online === 1 && ageSec < STALE_MS,
      trusted: d.trusted === 1 ? true : d.trusted === -1 ? -1 : false,
      last_seen: d.last_seen,
    };
  });

  res.json({ ok: true, devices: dbMapped });
});

// ── GET /api/v1/client/status/:id ─────────────────────────────────────────────
router.get('/status/:id', (req, res) => {
  const { id } = req.params;
  const live = getConnectedClients().find(c => c.device_id === id);
  const db = get("SELECT * FROM devices WHERE hostname = :h", { ':h': id });
  if (!live && !db) {
    return res.status(404).json({ ok: false, error: 'Device not found' });
  }
  res.json({ ok: true, device: { ...db, ...(live || {}), online: isClientConnected(id) } });
});

// ── POST /api/v1/client/command ───────────────────────────────────────────────
// Body: { device_id, type, ...params, timeout_ms? }
// Tries WS first; if device is offline (HTTP-only via Cloudflare), queues to DB.
router.post('/command', async (req, res) => {
  const { device_id, type, timeout_ms = 30_000, ...params } = req.body;
  if (!device_id || !type) {
    return res.status(400).json({ ok: false, error: 'device_id and type are required' });
  }

  // Check device exists and is approved
  const device = get("SELECT trusted, online FROM devices WHERE hostname = :h", { ':h': device_id });
  if (!device || device.trusted !== 1) {
    return res.status(404).json({ ok: false, error: `Device '${device_id}' not found or not approved` });
  }

  // Try WS via Carrier relay (Carrier owns all WS connections — Craft's client-manager is empty)
  try {
    const carrierPort = parseInt(process.env.PAN_CARRIER_INTERNAL_PORT) || 17760;
    const relayRes = await fetch(`http://127.0.0.1:${carrierPort}/api/carrier/client-send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id, type, timeout_ms, ...params }),
      signal: AbortSignal.timeout(timeout_ms + 2000),
    });
    const relayData = await relayRes.json();
    if (relayRes.ok && relayData.ok) {
      return res.json({ ok: true, result: relayData.result, via: 'websocket' });
    }
    // 404 = client not on WS → fall through to DB queue
    if (relayRes.status !== 404) {
      return res.status(relayRes.status).json(relayData);
    }
  } catch (err) {
    // Carrier relay failed (timeout, network) — fall through to DB queue
  }

  // Queue via DB for HTTP-polling clients (Cloudflare tunnel scenario)
  const cmdId = crypto.randomUUID();
  run(`INSERT INTO client_command_queue (id, device_id, type, params, queued_at)
       VALUES (:id, :d, :t, :p, :ts)`,
    { ':id': cmdId, ':d': device_id, ':t': type, ':p': JSON.stringify(params), ':ts': Date.now() });

  // Wait for result (device polls every 3s, so max ~6s before first result)
  const deadline = Date.now() + Math.min(timeout_ms, 120_000);
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    const row = get("SELECT result, error, completed_at FROM client_command_queue WHERE id = :id", { ':id': cmdId });
    if (row?.completed_at) {
      if (row.error) return res.status(500).json({ ok: false, error: row.error, via: 'http-queue' });
      return res.json({ ok: true, result: JSON.parse(row.result || 'null'), via: 'http-queue' });
    }
  }
  res.status(408).json({ ok: false, error: 'Command timed out — device did not respond', via: 'http-queue' });
});

// ── GET /api/v1/client/poll ───────────────────────────────────────────────────
// Called by pan-client.js every 3s to receive queued commands (HTTP tunnel fallback).
// Auth: device must be approved (trusted=1) in DB — invite token is only for initial registration.
router.get('/poll', (req, res) => {
  const { device_id } = req.query;
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  const device = get("SELECT trusted FROM devices WHERE hostname = :h", { ':h': device_id });
  if (!device || device.trusted !== 1) return res.status(403).json({ ok: false, error: 'Device not approved' });

  // Mark online on every poll
  run("UPDATE devices SET online = 1, last_seen = datetime('now','localtime') WHERE hostname = :h", { ':h': device_id });

  const row = get(`SELECT id, type, params FROM client_command_queue
    WHERE device_id = :d AND picked_up_at IS NULL ORDER BY queued_at ASC LIMIT 1`,
    { ':d': device_id });

  if (row) {
    run(`UPDATE client_command_queue SET picked_up_at = :t WHERE id = :id`,
      { ':t': Date.now(), ':id': row.id });
    const cmd = { id: row.id, type: row.type, ...JSON.parse(row.params || '{}') };
    return res.json({ ok: true, command: cmd });
  }

  res.json({ ok: true, command: null });
});

// ── POST /api/v1/client/result ────────────────────────────────────────────────
// Device submits command result after executing a polled command.
// Auth: device must be approved (trusted=1) — same as /poll.
router.post('/result', (req, res) => {
  const { device_id, id, ok: cmdOk, result, error } = req.body || {};
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  const device = get("SELECT trusted FROM devices WHERE hostname = :h", { ':h': device_id });
  if (!device || device.trusted !== 1) return res.status(403).json({ ok: false, error: 'Device not approved' });
  if (!id) return res.status(400).json({ ok: false, error: 'id required' });

  run(`UPDATE client_command_queue SET result = :r, error = :e, completed_at = :t
       WHERE id = :id AND device_id = :d`,
    { ':r': JSON.stringify(result ?? null), ':e': error || null, ':t': Date.now(), ':id': id, ':d': device_id });

  res.json({ ok: true });
});

// ── POST /api/v1/client/shell ─────────────────────────────────────────────────
// Like /command but streams shell output via SSE.
// Body: { device_id, command, cwd?, timeout_ms? }
router.post('/shell', async (req, res) => {
  const { device_id, command, cwd, timeout_ms = 60_000 } = req.body;
  if (!device_id || !command) {
    return res.status(400).json({ ok: false, error: 'device_id and command are required' });
  }
  if (!isClientConnected(device_id)) {
    return res.status(503).json({ ok: false, error: `Client '${device_id}' not connected` });
  }

  // SSE streaming
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Stream output chunks as they arrive, then send final result
  let closed = false;
  const cmdId = crypto.randomUUID();

  onShellOutput(cmdId, (chunk, stream) => {
    if (!closed) res.write(`data: ${JSON.stringify({ type: 'output', chunk, stream })}\n\n`);
  });

  // Note: sendToClient generates its own ID, so shell_output won't be matched to cmdId.
  // Full streaming requires sendToClientWithId (Phase 2 enhancement).
  // For now, output is buffered and returned in the final result.
  try {
    const result = await sendToClient(device_id, 'shell_exec', { command, cwd, timeout_ms }, timeout_ms + 5000);
    if (!closed) res.write(`data: ${JSON.stringify({ type: 'result', ...result })}\n\n`);
  } catch (err) {
    if (!closed) res.write(`data: ${JSON.stringify({ type: 'error', error: err.message })}\n\n`);
  }
  closed = true;
  res.end();
});

// ── GET /api/v1/client/invite ─────────────────────────────────────────────────
// Generates a one-time install token + install instructions.
// Query: ?name=bedroom-pc&ttl_minutes=30  (default 30 min — enough time to download + run installer)
router.get('/invite', async (req, res) => {
  const name = req.query.name || 'new-device';
  const ttlMinutes = parseInt(req.query.ttl_minutes) || 30;
  const token = createInviteToken(name, ttlMinutes * 60 * 1000);

  const port = parseInt(process.env.PAN_PUBLIC_PORT || process.env.PAN_CARRIER_PORT || '7777');

  // Priority: Cloudflare Tunnel > Tailscale Funnel > LAN IP > Tailscale IP > loopback
  // Cloudflare and Tailscale Funnel are publicly reachable — no enrollment needed on the client.
  const cfURL = getTunnelURL(); // Set by cloudflare-tunnel.js on boot
  // getTailscaleFunnelHost is now async (spawn-based with hard kill timer).
  // The handler is already an async function so we just await it.
  const funnelHost = !cfURL ? await getTailscaleFunnelHost(port) : null;
  let host, proto, httpProto, via;

  if (cfURL) {
    // Cloudflare Quick Tunnel — https, no explicit port
    const u = new URL(cfURL);
    host = u.host;
    proto = 'wss';
    httpProto = 'https';
    via = 'cloudflare-tunnel';
  } else if (funnelHost) {
    // Tailscale Funnel — https on port 443, no explicit port
    host = funnelHost;
    proto = 'wss';
    httpProto = 'https';
    via = 'tailscale-funnel';
  } else {
    const serverIP = getServerIP();
    host = `${serverIP}:${port}`;
    proto = 'ws';
    httpProto = 'http';
    via = serverIP.startsWith('100.') ? 'tailscale' : serverIP === '127.0.0.1' ? 'loopback' : 'lan';
  }

  const wsUrl = `${proto}://${host}`;
  const installUrl = `${httpProto}://${host}/install/${token}`;

  // Warn if the URL won't be reachable for a truly new device
  const warning = via === 'loopback'
    ? 'No LAN IP detected — new device must be on the same network as this hub'
    : via === 'tailscale'
      ? 'Only Tailscale IP available — new device must already be on Tailscale to use this link'
      : null;

  const windowsCmd = `irm ${installUrl} | iex`;
  const linuxCmd   = `curl -s ${installUrl} | bash`;
  const nodeCmd    = `node pan-client.js --hub ${wsUrl} --token ${token} --name ${name}`;

  res.json({
    ok: true,
    token,
    name,
    expires_in: `${ttlMinutes}m`,
    via,
    ...(warning ? { warning } : {}),
    install: {
      windows: windowsCmd,
      linux: linuxCmd,
      node: nodeCmd,
      url: installUrl,
    },
  });
});

// ── DELETE /api/v1/client/:id ────────────────────────────────────────────────
router.delete('/:id', (req, res) => {
  // Guard: allow from localhost or authenticated sessions only.
  const callerIp = req.ip || req.socket?.remoteAddress || '';
  const isLocalhost = callerIp === '127.0.0.1' || callerIp === '::1' || callerIp === '::ffff:127.0.0.1';
  const hasAuth = req.user && req.user.power >= 75; // admin or owner

  if (!isLocalhost && !hasAuth) {
    return res.status(403).json({ ok: false, error: 'Forbidden — localhost or admin session required' });
  }

  const { id } = req.params;
  try {
    // Look up hostname before deleting (id may come in as hostname or numeric id)
    const row = get("SELECT hostname FROM devices WHERE hostname = :h OR CAST(id AS TEXT) = :h", { ':h': id });
    const hostname = row?.hostname || id;
    run("DELETE FROM devices WHERE hostname = :h", { ':h': hostname });
    try {
      run(`INSERT INTO device_audit_log (action, hostname, caller_ip, endpoint, notes)
           VALUES ('deleted', :h, :ip, 'DELETE /api/v1/client/:id', NULL)`,
        { ':h': hostname, ':ip': callerIp });
    } catch {}
    res.json({ ok: true, device_id: hostname, deleted: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/v1/client/:id/approve ──────────────────────────────────────────
router.post('/:id/approve', (req, res) => {
  const { id } = req.params;
  try {
    // id may be a numeric DB id or a hostname — resolve to hostname
    const isNumeric = /^\d+$/.test(id);
    const row = isNumeric
      ? get('SELECT hostname FROM devices WHERE id = :id', { ':id': id })
      : get('SELECT hostname FROM devices WHERE hostname = :h', { ':h': id });
    if (!row) return res.status(404).json({ ok: false, error: `Device '${id}' not found` });
    approveDevice(row.hostname);
    res.json({ ok: true, device_id: row.hostname, trusted: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/v1/client/:id/deny ─────────────────────────────────────────────
router.post('/:id/deny', (req, res) => {
  const { id } = req.params;
  const callerIp = req.ip || req.socket?.remoteAddress || 'unknown';
  try {
    const isNumeric = /^\d+$/.test(id);
    const row = isNumeric
      ? get('SELECT hostname FROM devices WHERE id = :id', { ':id': id })
      : get('SELECT hostname FROM devices WHERE hostname = :h', { ':h': id });
    if (!row) return res.status(404).json({ ok: false, error: `Device '${id}' not found` });
    denyDevice(row.hostname, callerIp);
    res.json({ ok: true, device_id: row.hostname, trusted: false });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/v1/client/heartbeat ─────────────────────────────────────────────
// HTTP fallback heartbeat (for clients where WS heartbeat may be blocked).
// Now also returns any pending commands the client should pull — gives us
// an HTTP-poll command channel so clients without an active WebSocket
// connection (e.g. minipc right now) can still receive instructions
// from the hub, including self_update commands.
router.post('/heartbeat', (req, res) => {
  const { device_id, service_state, service_manager } = req.body;
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  try {
    if (service_state !== undefined || service_manager !== undefined) {
      run(`UPDATE devices SET online = 1,
           service_state = COALESCE(:ss, service_state),
           service_manager = COALESCE(:sm, service_manager),
           last_seen = datetime('now','localtime') WHERE hostname = :h`,
        { ':h': device_id, ':ss': service_state ?? null, ':sm': service_manager ?? null });
    } else {
      run("UPDATE devices SET online = 1, last_seen = datetime('now','localtime') WHERE hostname = :h", { ':h': device_id });
    }
  } catch {}
  // Drain pending commands for this device. _pendingClientCommands is a
  // simple in-memory queue. self_update lands here when WS isn't available.
  const pending = (_pendingClientCommands.get(device_id) || []).splice(0);
  res.json({ ok: true, connected: isClientConnected(device_id), commands: pending });
});

// ── Machine watch (machine-watch.js, board 1196) ─────────────────────────────
// POST /api/v1/client/event { device_id, device_name, kind, subject?, line, detail? }: a client tells
// the hub something happened on its machine. His phone gets one warning per problem.
router.post('/event', async (req, res) => {
  try {
    const { enqueuePhoneNote } = await import('./api.js');
    const r = noteEvent(req.body || {}, { notify: (title, body) => enqueuePhoneNote({ type: 'info', title: `${title}`, body }) });
    if (r.ok) console.log(`[machine-watch] ${req.body.device_name || req.body.device_id} ${req.body.kind}: ${String(req.body.line || '').slice(0, 100)}${r.warn ? ' (phone told)' : ''}`);
    res.status(r.ok ? 200 : 400).json(r);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// GET /api/v1/client/machines: each machine, when last heard from, and its open problems (the app's
// Diagnostics Machines card). Owner only.
router.get('/machines', (req, res) => {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'owner only' });
  try {
    const devices = all(`SELECT hostname, name, online, last_seen, device_type FROM devices WHERE COALESCE(device_type,'pc') NOT IN ('phone','tablet','watch','glasses')`);
    res.json({ machines: machinesNow({ devices }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// In-memory pending-command queue for HTTP-poll clients. Keyed by device_id.
// Cleared whenever the device drains via /heartbeat. WS-connected clients use
// sendToClient directly and never touch this; only HTTP-poll clients do.
const _pendingClientCommands = new Map();

// ── POST /api/v1/client/push-update ──────────────────────────────────────────
// Hub-side trigger: send a self_update command to a specific device. Uses WS
// if connected (instant); falls back to enqueuing for the next /heartbeat
// (max ~1 minute delay) if not. Either way the user doesn't have to touch
// the remote machine.
router.post('/push-update', async (req, res) => {
  const { device_id, strategy = 'git_pull', bundle = null } = req.body || {};
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  const params = { strategy };
  if (strategy === 'bundle' && bundle) params.bundle = bundle;
  try {
    if (isClientConnected(device_id)) {
      // WS path — fire and report whether the client acknowledged.
      fireToClient(device_id, 'self_update', params);
      return res.json({ ok: true, dispatched_via: 'ws', device_id, strategy });
    }
    // HTTP-poll path — enqueue for the next heartbeat.
    if (!_pendingClientCommands.has(device_id)) _pendingClientCommands.set(device_id, []);
    _pendingClientCommands.get(device_id).push({ id: `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: 'self_update', params });
    res.json({ ok: true, dispatched_via: 'http-queue', device_id, strategy, hint: 'Will be delivered on next /heartbeat (within ~1 min).' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── POST /api/v1/client/presence ──────────────────────────────────────────────
// Lightweight presence signal from pan-client devices. Called every 30s.
// Body: { device_id, user_id, activity, screen_title, confidence, platform }
router.post('/presence', (req, res) => {
  const { device_id, user_id, activity, screen_title, confidence, platform, idle_s } = req.body || {};
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  try {
    // idle_s: seconds since the PC's last keyboard or mouse input (pan-client, Nov 26), so a PC left
    // on is not taken as him being there (intuition/where.js).
    upsertDevicePresence({ device_id, user_id, activity, screen_title, confidence, platform, idle_s });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── POST /api/v1/client/register ─────────────────────────────────────────────
// Called by pan-client.js on first connect. Works through Cloudflare (no WebSocket needed).
// Creates a pending device record and broadcasts approval request to dashboard.
router.post('/register', (req, res) => {
  const { token, device_id, name, platform, arch, version, capabilities,
          hostname: dHostname, service_state, service_manager } = req.body || {};
  const deviceId = device_id || dHostname || 'unknown';
  const deviceName = name || deviceId;

  try {
    const existing = get("SELECT id, trusted FROM devices WHERE hostname = :h", { ':h': deviceId });
    if (existing?.trusted === -1) return res.status(403).json({ ok: false, error: 'Device was denied' });

    // Already-approved devices can re-register without a fresh invite token (e.g. after token expiry).
    // New devices (not in DB) always require a valid token.
    const alreadyApproved = existing?.trusted === 1;
    if (!alreadyApproved && !checkInviteToken(token)) {
      return res.status(401).json({ ok: false, error: 'Invalid or expired token' });
    }

    // Its chips, for the Models tab's machine list (compute.js). Never blocks the register.
    try { saveHardware(deviceId, req.body?.hardware); } catch {}

    // #497: register-time service_state stamp. We also set service_installed_at
    // only on first observation (or first non-null) so it represents "when this
    // device first reported it had a real service installed".
    const stampInstalled = (service_state && service_state !== 'none' && service_state !== 'manual')
      ? "service_installed_at = COALESCE(service_installed_at, datetime('now','localtime')),"
      : "";

    if (existing) {
      const newTrust = existing.trusted !== null ? existing.trusted : 0;
      run(`UPDATE devices SET name = :n, capabilities = :c, client_version = :v, online = 1, trusted = :t,
           service_state = COALESCE(:ss, service_state),
           service_manager = COALESCE(:sm, service_manager),
           ${stampInstalled}
           last_seen = datetime('now','localtime') WHERE hostname = :h`,
        { ':n': deviceName, ':c': JSON.stringify(capabilities || []), ':v': version || null, ':t': newTrust,
          ':ss': service_state ?? null, ':sm': service_manager ?? null, ':h': deviceId });
    } else {
      run(`INSERT INTO devices (hostname, name, device_type, capabilities, client_version, online, trusted,
                                service_state, service_manager, service_installed_at)
           VALUES (:h, :n, 'pc', :c, :v, 1, 0, :ss, :sm,
                   CASE WHEN :ss IN ('system','user') THEN datetime('now','localtime') ELSE NULL END)`,
        { ':h': deviceId, ':n': deviceName, ':c': JSON.stringify(capabilities || []), ':v': version || null,
          ':ss': service_state ?? null, ':sm': service_manager ?? null });
    }

    broadcastNotification('device_pending', {
      device_id: deviceId, name: deviceName, platform: platform || 'unknown',
      message: `New device wants to join: ${deviceName}`
    }).catch(() => {});

    console.log(`[PAN Clients] HTTP registration: ${deviceName} (${deviceId}) — pending approval`);
    res.json({ ok: true, status: 'pending', device_id: deviceId });
  } catch (e) {
    console.error('[PAN Clients] HTTP register error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── GET /api/v1/client/status ─────────────────────────────────────────────────
// Polled by pan-client.js to check if hub owner has approved/denied the device.
// Query params: device_id, token
// Auth: invite token (during the registration/approval window — before approval).
// Token may expire if polling takes too long; that's OK, device just retries registration.
router.get('/status', (req, res) => {
  const { device_id, token } = req.query;
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });
  const device = get("SELECT trusted, name FROM devices WHERE hostname = :h", { ':h': device_id });
  // Already-approved devices can check status without a valid token (e.g. after token expiry on reconnect).
  const alreadyApproved = device?.trusted === 1;
  if (!alreadyApproved && token && !checkInviteToken(token)) {
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  }
  if (!device) return res.json({ ok: true, status: 'unknown' });
  const status = device.trusted === 1 ? 'approved' : device.trusted === -1 ? 'denied' : 'pending';
  res.json({ ok: true, status, name: device.name });
});

// ── POST /api/v1/client/metrics ───────────────────────────────────────────────
// Agent script on any device POSTs resource metrics every 30s.
// Body: { device_id, cpu_pct, ram_pct, ram_used_mb, ram_total_mb,
//         disk_pct?, disk_free_gb?, net_up_kbps?, net_down_kbps?, platform? }
router.post('/metrics', (req, res) => {
  const { device_id, cpu_pct, ram_pct, ram_used_mb, ram_total_mb,
          disk_pct, disk_free_gb, net_up_kbps, net_down_kbps, platform, extra } = req.body || {};
  if (!device_id) return res.status(400).json({ ok: false, error: 'device_id required' });

  try {
    run(`INSERT INTO device_metrics
         (device_id, cpu_pct, ram_pct, ram_used_mb, ram_total_mb,
          disk_pct, disk_free_gb, net_up_kbps, net_down_kbps, platform, extra)
         VALUES (:d, :cpu, :ram, :ru, :rt, :dp, :dfg, :nu, :nd, :pl, :ex)`,
      { ':d': device_id, ':cpu': cpu_pct ?? null, ':ram': ram_pct ?? null,
        ':ru': ram_used_mb ?? null, ':rt': ram_total_mb ?? null,
        ':dp': disk_pct ?? null, ':dfg': disk_free_gb ?? null,
        ':nu': net_up_kbps ?? null, ':nd': net_down_kbps ?? null,
        ':pl': platform || null, ':ex': JSON.stringify(extra || {}) });

    // Keep last 24h only — prune old rows for this device
    run(`DELETE FROM device_metrics WHERE device_id = :d
         AND created_at < datetime('now', '-24 hours', 'localtime')`, { ':d': device_id });

    // Touch last_seen so device shows online
    run(`UPDATE devices SET online = 1, last_seen = datetime('now','localtime')
         WHERE hostname = :h`, { ':h': device_id });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }

  res.json({ ok: true });
});

// ── GET /api/v1/client/metrics ────────────────────────────────────────────────
// Returns latest metric snapshot per device (for the dashboard Devices widget).
// Optional ?device_id=xxx for a single device. Optional ?history=1 for last hour.
router.get('/metrics', (req, res) => {
  try {
    const { device_id, history } = req.query;

    if (history && device_id) {
      // Last 60 samples for sparkline / graph
      const rows = all(`SELECT * FROM device_metrics WHERE device_id = :d
                        ORDER BY created_at DESC LIMIT 60`, { ':d': device_id });
      return res.json({ ok: true, history: rows.reverse() });
    }

    // Latest sample per device (within last 2 min = still live)
    const rows = all(`
      SELECT m.*
      FROM device_metrics m
      INNER JOIN (
        SELECT device_id, MAX(created_at) AS max_ts
        FROM device_metrics
        WHERE created_at > datetime('now', '-2 minutes', 'localtime')
        GROUP BY device_id
      ) latest ON m.device_id = latest.device_id AND m.created_at = latest.max_ts
      ${device_id ? 'WHERE m.device_id = :d' : ''}
      ORDER BY m.device_id
    `, device_id ? { ':d': device_id } : {});

    res.json({ ok: true, metrics: rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── GET /api/v1/client/audit-log ─────────────────────────────────────────────
// Returns the last 50 device audit log entries (deletions, denials, approvals).
router.get('/audit-log', (req, res) => {
  try {
    const rows = all(
      `SELECT id, created_at, action, hostname, caller_ip, endpoint, notes
       FROM device_audit_log ORDER BY id DESC LIMIT 50`
    );
    res.json({ ok: true, entries: rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;

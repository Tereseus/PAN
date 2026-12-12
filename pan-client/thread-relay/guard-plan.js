// The relay guard's choices, kept pure so they can be tested (relay.js guard does the work).
//
// The owner, Dec 4 2026: the laptop's graphics fault took the Claude app down while he was driving,
// and with it the relay thread and its wait loop, so his voice messages to his threads failed
// ("the relay never picked it up"). The guard is ΠAN's small always on part on each computer: it
// does nothing while the relay thread's wait loop runs. When the loop has been gone a while it
// starts the Claude app again if it is closed, and sends the held messages to their threads itself,
// in the background (the Claude program the app ships, resuming the same thread, so the thread keeps
// the talk). It never sends into a thread the app has open: it holds that message for the relay.

export const RELAY_GAP_MS = 2 * 60_000;     // the relay thread starts the next wait within a minute of a job
export const LAUNCH_EVERY_MS = 5 * 60_000;  // start the app at most this often
export const GIVE_UP_MS = 5 * 60_000;       // a message still held this long after it was asked fails with a reason

/** Is the relay thread's wait loop there? lockAgeMs: since the loop last touched its lock. */
export function relayUp({ waitPidAlive, lockAgeMs }) {
  return !!waitPidAlive || Number(lockAgeMs) < RELAY_GAP_MS;
}

/** What the guard does now. appUp: true, false, or null when it cannot tell (not Windows).
 *  socket: this computer's Claude sessions take messages on their own sockets (liveSession), so
 *  the guard delivers everything itself and the relay thread spends no tokens (board 1357, Dec 10). */
export function guardPlan({ waitPidAlive, lockAgeMs, appUp, lastLaunchAt = 0, now = Date.now(), socket = false }) {
  if (relayUp({ waitPidAlive, lockAgeMs })) return { relayUp: true, launchApp: false, takeOver: !!socket };
  return { relayUp: false, launchApp: appUp === false && now - lastLaunchAt >= LAUNCH_EVERY_MS, takeOver: true };
}

/**
 * The running Claude session that has this thread, from the session registry (board 1357, Dec 10).
 * Each running session writes <config>/sessions/<pid>.json (sessionId, hostSessionId, name, status,
 * messagingSocketPath) and <pid>.<hash>.key ({ peerToken }), readable by its own user only. A
 * program that writes {"type":"auth","token":peerToken} and then {"type":"user","message":...} to
 * that socket puts a message into the session, as one from another session: no relay thread, no
 * tokens. entries: [{ pid, sessionId, hostSessionId, messagingSocketPath, peerToken }].
 */
export function liveSession({ cliSessionId, hostSessionId } = {}, entries = [], alive = () => true) {
  return (entries || []).find(e => e && e.messagingSocketPath && e.peerToken && alive(e.pid)
    && ((cliSessionId && e.sessionId === cliSessionId) || (hostSessionId && e.hostSessionId === hostSessionId))) || null;
}

/** Does a Claude program the app started have this thread open? lines: process command lines. */
export function openInApp(cliSessionId, lines) {
  if (!cliSessionId) return false;
  return (lines || []).some(l => l.includes(`--resume=${cliSessionId}`) || l.includes(`--resume ${cliSessionId}`));
}

/** Is the Claude desktop app itself running? lines: command lines of the processes named claude
 *  (Windows: Claude.exe; Linux: /usr/lib/claude-desktop/claude-desktop). Its helpers carry --type=. */
export function appRunning(lines) {
  return (lines || []).some(l => /claude\.exe|claude-desktop[\\/]claude-desktop(?:\s|$)/i.test(l) && !/--type=/.test(l) && !/claude-code[\\/]/i.test(l));
}

/**
 * What to do with one message. open: the app has that thread open (its program keeps the talk in
 * memory, so a turn sent beside it would be lost from the thread's view). 'send' | 'hold' | 'give_up'.
 */
export function sendPlan({ open, askedAt, now = Date.now() }) {
  if (!open) return 'send';
  return now - Number(askedAt || 0) >= GIVE_UP_MS ? 'give_up' : 'hold';
}

const MODES = new Set(['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']);   // claude --help, 2.1.330

/** The Claude program's arguments for one message into a thread, from the thread's own settings. */
export function headlessArgs(meta, message) {
  const a = ['-p', String(message), '--resume', String(meta.cliSessionId), '--output-format', 'json'];
  if (meta.model) a.push('--model', String(meta.model));
  if (meta.effort && !meta.effortInherited) a.push(`--effort=${meta.effort}`);
  if (MODES.has(meta.permissionMode)) a.push('--permission-mode', meta.permissionMode);
  return a;
}

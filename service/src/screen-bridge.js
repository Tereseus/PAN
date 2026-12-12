// The hub's one screen control bridge (board 1326): the commands waiting for each phone's
// accessibility service (screen-control.js) and the answers coming back. Shared by the HTTP routes
// (routes/api.js /api/v1/accessibility*) and his smart model's phone tools (smart-tools.js), so a
// tool's tap and a route's tap wait in the same queue and reach the same device.

import { createScreenControl, deviceKey } from './screen-control.js';

export const screenControl = createScreenControl();
const pending = new Map();   // command id -> resolve

/** A device sent back the result of a command. */
export function screenResult(id, result) {
  const p = pending.get(id);
  if (p) { pending.delete(id); p(result); }
}

/**
 * Sends one command to a device and waits for its answer. Never throws: { ok: false, error } when no
 * device has screen control on, the device named is not on, or it does not answer in time.
 */
export function screenCommand(action, params = {}, device = '', waitMs = 15_000) {
  const id = `a11y-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const queued = screenControl.add({ id, action, ...params }, device);
  if (queued.error) return Promise.resolve({ ok: false, error: queued.error });
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, device: queued.device, error: `The device did not answer in ${Math.round(waitMs / 1000)} seconds.` }); }, waitMs);
    pending.set(id, (result) => { clearTimeout(timer); resolve(result && typeof result === 'object' ? { device: queued.device, ...result } : { ok: false, device: queued.device, error: 'no answer' }); });
  });
}

/**
 * Pure: which screen control device is the phone a turn came from. A turn's device id is the app's
 * name for itself ("phone-pixel-10-pro"); the accessibility service names itself by its model
 * ("pixel-10-pro"). Returns the live device key, or '' when that phone does not have it on.
 */
export function screenDeviceFor(turnDevice, live = []) {
  const want = deviceKey(turnDevice);
  if (!want) return '';
  const keys = live.map((l) => l.device);
  return keys.find((k) => k === want || `phone-${k}` === want || want.endsWith(`-${k}`)) || '';
}

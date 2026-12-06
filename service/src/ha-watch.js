// Plugs and lights that drop off (board 1278, the owner Dec 6: his Tapo plugs keep falling off and
// he has to add them again by hand). Home Assistant marks a device "unavailable" when it stops
// answering. ΠAN watches for that in HA's event stream (home-assistant.js) and works on it in the
// background:
//   - after RETRY_MS still unavailable: ask HA to reconnect it (reload the integration entry the
//     device belongs to, homeassistant.reload_config_entry), once;
//   - after TELL_MS still unavailable: tell him once, in plain words, as an alert on his hub;
//   - when it answers again, it is forgotten.
// A plug that fell off the Wi-Fi altogether cannot be brought back from here; the alert says so.

import { callService } from './home-assistant.js';

export const RETRY_MS = 5 * 60_000;
export const TELL_MS = 20 * 60_000;
const WATCHED = /^(switch|light)\./;

const gone = new Map();   // entity_id -> { name, since, retried, told }

/** A state change from HA. */
export function noteState(entityId, to, name, now = Date.now()) {
  if (!WATCHED.test(String(entityId || ''))) return;
  if (to === 'unavailable') {
    if (!gone.has(entityId)) gone.set(entityId, { name: name || entityId, since: now, retried: false, told: false });
  } else if (gone.has(entityId)) {
    const g = gone.get(entityId);
    gone.delete(entityId);
    if (g.retried) console.log(`[HA watch] ${g.name} is back after ${Math.round((now - g.since) / 60_000)} min`);
  }
}

/** Pure: what to do now for each missing device. -> [{ entityId, name, act: 'retry'|'tell', mins }] */
export function dueActions(list, now = Date.now()) {
  const out = [];
  for (const [entityId, g] of list) {
    const ms = now - g.since;
    if (!g.retried && ms >= RETRY_MS) out.push({ entityId, name: g.name, act: 'retry', mins: Math.round(ms / 60_000) });
    else if (g.retried && !g.told && ms >= TELL_MS) out.push({ entityId, name: g.name, act: 'tell', mins: Math.round(ms / 60_000) });
  }
  return out;
}

/** The devices missing now, for a status line. */
export function missingNow() {
  return [...gone].map(([entityId, g]) => ({ entity_id: entityId, name: g.name, since: g.since }));
}

async function tick(now = Date.now()) {
  for (const a of dueActions(gone, now)) {
    const g = gone.get(a.entityId);
    if (!g) continue;
    if (a.act === 'retry') {
      g.retried = true;
      try {
        await callService('homeassistant', 'reload_config_entry', { entity_id: a.entityId });
        console.log(`[HA watch] ${a.name} unavailable ${a.mins} min: asked Home Assistant to reconnect it`);
      } catch (e) { console.warn(`[HA watch] reconnect of ${a.name} failed: ${e.message}`); }
    } else {
      g.told = true;
      try {
        const { createAlert } = await import('./routes/dashboard.js');
        createAlert({
          alert_type: 'home_device_gone', severity: 'info',
          title: `${a.name} is not answering`,
          detail: `${a.name} has not answered Home Assistant for ${a.mins} minutes, and reconnecting it did not help. It may have dropped off your Wi-Fi: check that it has power and is on your home network.`,
        });
      } catch (e) { console.warn(`[HA watch] could not raise the alert: ${e.message}`); }
    }
  }
}

setInterval(() => { tick().catch(() => {}); }, 60_000).unref?.();

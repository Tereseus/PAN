// What ΠAN does on this setup today, read from its live state (board 1281, Dec 8 2026).
//
// Asked how to use ΠAN, it said it could not do computers, Android or several apps (Dec 6); asked
// about forgetting a moment it said there was no delete (report 114), while Memory has one; asked
// whether it keeps what other people say it gave design advice (report 116); asked in the car whether
// tethering turns on by itself it said it could not see that setting. Its picture of itself was its
// own guess. This sheet goes to the smart model on his own turns (smart-context.js), so the answer
// comes from what is set up. The kept Claude program sends a repeated block once (smart-ready.js
// trimRepeats), so it costs a turn almost nothing after the first.
//
// Live parts: which phones ΠAN can use now, which computers take commands now, web lookup, Home
// Assistant, the keep_others switch, the smart model. Fixed parts are features the code has; the
// "not yet" line names what is planned but not working, so it is not claimed (keep it true).
import { get } from './db.js';

const REFRESH_MS = 60_000;
let kept = { at: 0, text: '' };
let busy = null;

const setting = (key, dflt = '') => {
  try { return String(get('SELECT value FROM settings WHERE key = :k', { ':k': key })?.value ?? dflt).replace(/^"|"$/g, '').trim(); } catch { return dflt; }
};

/** Pure: the sheet from what is live. Each field may be missing. */
export function sheetFrom({ phones = [], computers = null, web = false, home = null, keepOthers = true, smart = '' } = {}) {
  const L = ['What ΠAN does on this setup today (read from its live state just now; this is fact). When he asks what ΠAN can do, how to use it, or whether it keeps or deletes something, answer from this and never claim ΠAN cannot do something listed here.'];
  L.push(`- His phone: ΠAN opens apps, reads what is on the screen, taps, types and scrolls, and asks him before anything is sent, bought or deleted. ${phones.length ? `On now for: ${phones.join(', ')}.` : 'No phone has ΠAN\'s screen control on right now (Accessibility, ΠAN).'} With ΠAN as the phone's assistant, holding the assistant button hands ΠAN what is on the screen.`);
  if (computers) L.push(`- His computers: ΠAN runs commands, opens programs and pages, reads what each screen shows and sends files to his phone, asking first before anything that changes something. ${computers.length ? `On and taking commands now: ${computers.join(', ')}.` : 'None is on and taking commands right now.'} It gives work to his Claude threads by voice and reads him the answers.`);
  L.push('- Memory: every moment he talked is kept and searchable, with who said each line (him, a person by name, someone else, or unknown). Deleting a moment in Memory removes every copy, the sound too.');
  L.push(`- Other people near him: ${keepOthers ? 'kept like his own lines, their sound and their words, by his choice; Settings, Privacy, "Keep nothing of other people" stops that.' : 'not kept: "Keep nothing of other people" is on, so neither their sound nor their words are kept.'}`);
  L.push('- Listening: Normal, Listen only, Name only, Mute, and Don\'t remember (keeps nothing until turned back), each one sentence away.');
  L.push('- Also: timers and alarms, notes, his own rules ("when I say this, do that"), photos and looks through the camera, translation between two people each hearing their own language, where he is and what he is doing.');
  L.push(`- Looking things up: ${web ? 'on, it searches the web for questions about the world.' : 'web search is off; offline Wikipedia and its own knowledge only.'}`);
  if (home) L.push(`- His home: ${home}`);
  if (smart) L.push(`- Hard questions go to his own smart model: ${smart}.`);
  L.push('- Not working yet: USB tethering turning on by itself when the phone is plugged into the car (planned, not wired).');
  return L.join('\n');
}

async function readLive() {
  const live = { web: /^all$/i.test(setting('web_lookup')), keepOthers: setting('keep_others', 'on').toLowerCase() !== 'off' };
  try { const { screenControl } = await import('./screen-bridge.js'); live.phones = screenControl.devices().map((d) => d.name || d.device).filter(Boolean); } catch {}
  try { const { computersNow } = await import('./computer-use.js'); live.computers = (await computersNow()).map((c) => c.name).filter(Boolean); } catch {}
  try {
    const { haStatus } = await import('./home-assistant.js');
    const h = haStatus();
    live.home = h.configured && h.enabled ? 'lights, plugs and fans through Home Assistant, by voice.' : 'Home Assistant is not set up.';
  } catch {}
  try { const { smartModel } = await import('./smart-model-pick.js'); live.smart = String(smartModel() || '').replace(/^[a-z]+:/, ''); } catch {}
  return sheetFrom(live);
}

/** The sheet, never waiting on the slow parts: the last one kept, refreshed in the background. */
export async function panToday() {
  const stale = Date.now() - kept.at > REFRESH_MS;
  if (stale && !busy) busy = readLive().then((text) => { kept = { at: Date.now(), text }; }).catch(() => {}).finally(() => { busy = null; });
  if (!kept.text && busy) await Promise.race([busy, new Promise((r) => setTimeout(r, 1500))]);
  return kept.text;
}

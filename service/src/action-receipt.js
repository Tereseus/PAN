// ΠAN only says it did something when the turn really carries the action (board 1148, the owner
// Nov 29). The voice model writes the words and, apart from them, may or may not hand an action to
// the device. Asked "set a timer for ten minutes", it said "Ten minutes it is." with no timer in
// the result (quick assist bench, Nov 28). Code checks the reply against the turn's own receipt:
// the actions, the route, the camera, the intent. A reply that claims a done thing with nothing
// behind it is replaced by a plain line saying nothing was done.
//
// On a turn whose line asks for an action, the reply is held whole (it is short) so the claim is
// never spoken first. Saves and reminders are checked earlier, in his-reports.js honestReply.

// His line asks for something to be done on a device or in the world.
const DEED = /^(?:(?:hey|hi|ok|okay|so|please|pan|pam|can you|could you|would you|will you|i want you to|go ahead and)[,\s]+)*(?:set|start|play|pause|resume|skip|call|ring|dial|phone|text|message|send|navigate|take me|get me|drive me|direct me|open|launch|turn|switch|wake me|put on|dim|brighten|mute|unmute|lock|book|cancel|snooze|silence|enable|disable)\b|\b(?:timer for|alarm for|set (?:a |an )?(?:timer|alarm)|volume (?:up|down)|(?:louder|quieter) please)\b/i;
// The reply says it was done, or is being done right now.
const CLAIMS = /^\W*(?:on|off|okay|ok|sure|there you go)\W*$|\b(?:done|all set|it is|it'?s (?:on|off|open|up|down)|on it|got it|will do|sure thing|you got it|coming up|i'?ll (?:keep|turn|set|play|call|ring|open|start|put|make|switch|text|send|dim|mute)|i'?ve (?:set|started|sent|called|opened|turned|switched|put|added|booked|paused|skipped|muted)|(?:timer|alarm|music|call|route|navigation|flashlight|torch|light|lights) (?:is |are |has been |have been )?(?:set|on|off|started|running|playing|paused|going|open|ready)|setting (?:a |an |the |your )?(?:timer|alarm)|timer set|alarm set|playing|calling|dialing|ringing|navigating|heading to|starting|started|opening|opened|turning (?:on|off|up|down)|turned (?:on|off|up|down)|switching|switched|skipping|skipped|pausing|paused|sending|sent|texting|texted|muting|muted|dimming|dimmed)\b/i;
const CANT = /\b(?:can'?t|cannot|couldn'?t|unable|not able|don'?t have|no access|not set up|isn'?t set up|not connected|didn'?t|won'?t|not yet)\b/i;

export function asksForDeed(text) {
  return DEED.test(String(text || '').trim());
}

/** The reply says the thing was done, without a no and without asking first. */
export function claimsDeed(reply) {
  const r = String(reply || '').trim();
  if (!r || r.startsWith('[') || /\?\s*$/.test(r) || CANT.test(r)) return false;
  return CLAIMS.test(r);
}

/** The turn carries something a device or the hub will do. */
export function carriesDeed(r = {}) {
  // tools_done: what his smart model's tools did on the hub this turn (smart-tools.js, board 1250).
  return !!((Array.isArray(r.actions) && r.actions.length) || (Array.isArray(r.tools_done) && r.tools_done.length) || r.camera || r.route || r.desktopAction || r.action || r.mute || r.listen_mode
    || r.entity_id || (r.intent && !['query', 'chat', 'conversation', 'answer', 'ambient', 'cancelled'].includes(r.intent)));
}

/** The plain line for an action that was claimed and not done, by what he asked for. */
export function notDoneLine(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(?:timer|alarm|wake me)\b/.test(t)) return "I didn't set that, so nothing is running. Ask me again.";
  if (/\b(?:call|ring|dial|phone)\b/.test(t)) return "I didn't place that call. Ask me again.";
  if (/\b(?:text|message|send|email)\b/.test(t)) return "I didn't send anything.";
  if (/\b(?:navigate|take me|get me|drive me|direct me|directions?|route)\b/.test(t)) return "I didn't start the route. Ask me again.";
  if (/\b(?:play|pause|resume|skip|music|song|volume|louder|quieter|mute|unmute)\b/.test(t)) return "I didn't change the music. Ask me again.";
  if (/\b(?:flashlight|torch|bluetooth|wi-?fi|brightness|screen|do not disturb|airplane|setting)\b/.test(t)) return "I didn't change that setting. Ask me again.";
  if (/\b(?:light|lights|lamp|plug|heating|dim|brighten)\b/.test(t)) return "I didn't switch anything.";
  if (/\b(?:open|launch)\b/.test(t)) return "I didn't open anything. Ask me again.";
  return "I didn't actually do that, so nothing changed.";
}

/** The turn's result with an honest reply when the reply claims an action the turn does not carry. */
export function checkReceipt(text, result = {}) {
  if (!result || !asksForDeed(text) || carriesDeed(result) || !claimsDeed(result.response)) return null;
  return { ...result, response: notDoneLine(text), speech_act: 'answer', reason: 'no_receipt', claimed: String(result.response || '').slice(0, 200) };
}

/** Wraps a turn's events: on a line that asks for an action the reply is held whole and checked. */
export async function* receiptGate(events, text, log = console.log) {
  if (!asksForDeed(text)) { yield* events; return; }
  const held = [];
  for await (const ev of events) {
    if (ev?.type !== 'done') { held.push(ev); continue; }
    const fixed = checkReceipt(text, ev.result);
    if (fixed) {
      log(`[receipt] claimed with no action behind it: ${JSON.stringify(String(ev.result?.response || '').slice(0, 80))} -> honest line`);
      for (const h of held) if (h?.type !== 'chunk') yield h;
      yield { type: 'chunk', text: fixed.response };
      yield { ...ev, result: fixed };
    } else {
      yield* held;
      yield ev;
    }
    held.length = 0;
  }
  yield* held;
}

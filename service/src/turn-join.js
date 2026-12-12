// turn-join.js: one line, one answer, by the device's own turn key (board 1309, car Dec 7).
//
// What happened: the app hears his line A and sends it (turn_key KA). The hub answers it, but he is
// still talking, so the app holds the answer (replyWaiting) and does not speak it. His next words B
// commit; the app's carry-on joins them to A (PanForegroundService onSpeech, TurnRules JOIN), drops
// B's own audio stream ("dropped (phone dropped it)" in the hub log) and sends "A B" with A's and B's
// sound as a new turn. The hub had already finished A as if its answer had been said: stored it with
// that answer, noted it as ΠAN's last words (own-tail), labelled it in the turn book, and so on. Then
// it heard A a second time inside "A B" and answered again ("I missed the worry there", "last turn:
// missed (he said it again with the name)"). Four times in 13 minutes.
//
// The app now names the turn it joins (joins_turn: KA). The hub drops A's effects that are still in
// memory, and stores "A B" saying it replaces A. A turn sent again under a key the hub already
// answered (a resend after the link dropped) gets that answer again and is not run twice.

/**
 * What to do with an arriving turn. results: turn-results.js; device: the asking device;
 * turnKey: this turn's key; joinsTurn: the key of the turn it carries, if any.
 * Returns { replay: done } when this key was already answered, else { joins: null | { key, state } }.
 */
export function turnJoin({ results, device, turnKey = '', joinsTurn = '' } = {}) {
  if (turnKey) {
    const r = results.get(device, turnKey);
    if (r.state === 'done') return { replay: r.done };
  }
  const key = typeof joinsTurn === 'string' && joinsTurn && joinsTurn !== turnKey ? joinsTurn : '';
  if (!key) return { joins: null };
  return { joins: { key, state: results.get(device, key).state } };   // 'done' | 'running' | 'unknown'
}

// The hub's own turn id for each device turn key, so the joined turn can name the one it replaces in
// what it stores (memory and recaps can then skip the earlier one). Memory only, two minutes.
const ids = new Map();   // `${device}\n${key}` -> { turnId, at }
const TTL_MS = 120_000;

export function noteTurnId(device, key, turnId, now = Date.now()) {
  if (!device || !key || !turnId) return;
  for (const [k, v] of ids) if (now - v.at > TTL_MS) ids.delete(k);
  ids.set(`${device}\n${key}`, { turnId, at: now });
}

export function turnIdOf(device, key, now = Date.now()) {
  const v = ids.get(`${device}\n${key}`);
  return v && now - v.at <= TTL_MS ? v.turnId : null;
}

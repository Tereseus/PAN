// The owner's rules for lending a computer to jobs (the compute pool, board 1353; the owner, Dec 9: friends
// only, nights only if he says so, and never while someone is using it). Setting compute_rules:
// { "<device id>": { "hours": "01:00-07:00", "idle_s": 300, "on_battery": false } }. A machine is free
// for jobs only when its owner switch for jobs (setting jobs_allowed) is on and every rule holds now; otherwise
// `held_by` says why, in plain words. Hours are the hub's own clock.

export const DEFAULT_IDLE_S = 120;

/** Pure: minutes after midnight for "HH:MM", or null. */
export function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

/** Pure: is `now` (minutes after midnight) inside "HH:MM-HH:MM"? Ranges may wrap past midnight. */
export function inHours(range, nowMin) {
  const [a, b] = String(range || '').split('-').map(minutesOf);
  if (a == null || b == null) return true;   // no valid range: no time limit
  return a <= b ? nowMin >= a && nowMin < b : nowMin >= a || nowMin < b;
}

/** Pure: why this machine is not free for a job now ([] = free). */
export function heldBy({ allowed, rules = {}, status, online = true, now = new Date() }) {
  const why = [];
  if (!allowed) why.push('its owner has not turned on jobs for it');
  if (!online) why.push('it is off or not connected');
  if (!status) { why.push('it has not said what it has free (old ΠAN client)'); return why; }
  if (Date.now() - Number(status.at || 0) > 5 * 60_000) why.push('its last report is over 5 minutes old');
  if (rules.hours && !inHours(rules.hours, now.getHours() * 60 + now.getMinutes())) why.push(`it only takes jobs ${rules.hours}`);
  const idle = Number(rules.idle_s ?? DEFAULT_IDLE_S);
  if (status.desktop_session && Number.isFinite(status.owner_idle_s) && status.owner_idle_s < idle) why.push('someone is using it');
  if (status.games_running > 0) why.push('a game is running on it');
  if (rules.on_battery === false && status.on_battery === true) why.push('it is on battery');
  return why;
}

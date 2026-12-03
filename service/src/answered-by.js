// Who answered each voice line (the owner, Dec 3: "it should say that in the logs as to which model
// it went to"): 'phone' (the phone's own models), 'hub' (the hub's voice model or hub model) or
// 'smart' (his smart model, scrubbed on the way). Kept per turn for the stored turn (routes/api.js
// recordVoiceTurn writes it into the RouterCommand event) and logged with the model's name only,
// never the words.
const BY = new Map();

/** Note who answered this turn. The last note wins (a smart model that failed falls back to the hub). */
export function noteAnswerer(turnId, by, model = '', scrubbed = false) {
  if (!turnId) return;
  BY.set(String(turnId), { by, model: String(model || ''), scrubbed: !!scrubbed });
  while (BY.size > 300) BY.delete(BY.keys().next().value);
  console.log(`[answered-by] ${by}${model ? ` (${model})` : ''}${scrubbed ? ', scrubbed' : ''}`);
}

/** Who answered this turn; the hub when nothing was noted (every path that is not the smart model runs there). */
export function answererOf(turnId) {
  return BY.get(String(turnId || '')) || { by: 'hub', model: '', scrubbed: false };
}

// How much is taken out of a prompt before it goes to a model off his machines (the owner, Dec 3:
// "there should be scrubness, like settings... on by default... part of the developer options").
// Setting cloud_scrub:
//   'full'  (default) the pattern scrub (anonymize.js: emails, phone, card and ID numbers, map
//           positions, street addresses) AND his people and towns swapped for stand-ins (mask.js);
//   'names' only his people and towns swapped;
//   'off'   nothing taken out (the owner's own hub: his own Claude, "I don't care").
// The hub's own models never see a scrub difference: this is only for cloud-tier models.
import { get, run } from './db.js';

export const SCRUB_LEVELS = ['full', 'names', 'off'];

export function scrubLevel() {
  try {
    const v = String(get("SELECT value FROM settings WHERE key = 'cloud_scrub'")?.value || '').replace(/^"|"$/g, '').trim().toLowerCase();
    return SCRUB_LEVELS.includes(v) ? v : 'full';
  } catch { return 'full'; }
}

export function setScrubLevel(level) {
  const v = SCRUB_LEVELS.includes(String(level)) ? String(level) : 'full';
  run("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('cloud_scrub', :v, datetime('now','localtime'))", { ':v': v });
  return v;
}

/** Pure: whether the pattern scrub runs for a cloud model at this level. */
export const patternScrubAt = (level) => level === 'full';
/** Pure: whether his people and towns are swapped at this level. */
export const namesMaskAt = (level) => level !== 'off';

// scrub-level.js pure parts: full runs both scrubs, names only the people and towns swap, off none.
import assert from 'node:assert/strict';
import { patternScrubAt, namesMaskAt, SCRUB_LEVELS } from '../scrub-level.js';

assert.deepEqual(SCRUB_LEVELS, ['full', 'names', 'off']);
assert.equal(patternScrubAt('full'), true);
assert.equal(patternScrubAt('names'), false);
assert.equal(patternScrubAt('off'), false);
assert.equal(namesMaskAt('full'), true);
assert.equal(namesMaskAt('names'), true);
assert.equal(namesMaskAt('off'), false);
console.log('scrub-level ok');

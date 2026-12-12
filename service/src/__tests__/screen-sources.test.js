// Board 1349: text shown on his screen says where it came from. Standalone: node service/src/__tests__/screen-sources.test.js
import assert from 'node:assert/strict';
import { withSources } from '../screen-report.js';
import { sourceOf } from '../smart-ready.js';
assert.deepEqual(sourceOf('WebSearch', { query: 'Lisbon cold  December' }), { tool: 'WebSearch', what: 'Lisbon cold December' });
assert.deepEqual(sourceOf('mcp__pan__computer_run', { computer: 'desktop-mint', command: 'curl -s https://api.open-meteo.com/x' }), { tool: 'computer_run', what: 'curl -s https://api.open-meteo.com/x' });
assert.equal(sourceOf('', {}), null);
const a = withSources('Tonight 2 degrees.', [{ tool: 'WebSearch', what: 'Lisbon forecast' }, { tool: 'WebFetch', what: 'https://example.org/a' }]);
assert.match(a, /\*\*Where this came from\*\*\n- Web search: Lisbon forecast\n- Page read: https:\/\/example.org\/a$/);
assert.match(withSources('A list.', []), /Not looked up: from what the model already knows\.$/);
assert.equal(withSources('', [{ tool: 'WebSearch', what: 'x' }]), '');
console.log('screen-sources ok');
